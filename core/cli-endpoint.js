/**
 * 起動中のアプリと CLI のあいだの、手元だけの通り道。
 *
 * アプリが起動しているあいだに CLI がファイルへ直接書くと、アプリの持っているグラフと
 * 履歴（元に戻す）がずれる。そこで CLI の書く操作は、起動中のアプリに渡して、アプリが
 * ふつうの操作と同じ順番待ちの列で実行する（画面にもすぐ出て、「元に戻す」で戻せる）。
 *
 * - 通り道は名前付きパイプ（Windows）か、Unix ドメインソケット。ネットワークの
 *   ポートは開かない（ほかのマシンからは届かない）。
 * - アプリは、設定の置き場所に `cli-endpoint.json`（通り道・プロセス番号・合言葉）を、
 *   本人だけが読めるように書く。CLI はそれを読んで、合言葉を添えて頼む。
 * - 1 回の接続で 1 つの依頼。依頼も返事も 1 行の JSON。
 */
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const ENDPOINT_FILE = "cli-endpoint.json";
/** 依頼の大きさの上限（本文をまとめて書き換えても足りる大きさ）。 */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/** 設定の置き場所ごとに決まる通り道の名前。同じ置き場所のアプリと CLI が同じ名前になる。 */
function endpointPath(dataDirectory, platform = process.platform) {
  let user = "user";
  try {
    user = os.userInfo().username;
  } catch {
    // 利用者名が取れない環境
  }
  const hash = crypto
    .createHash("sha256")
    .update(`${user}\n${path.resolve(dataDirectory).toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
  if (platform === "win32") return `\\\\.\\pipe\\task-manage-cli-${hash}`;
  return path.join(os.tmpdir(), `task-manage-cli-${hash}.sock`);
}

function endpointFile(dataDirectory) {
  return path.join(dataDirectory, ENDPOINT_FILE);
}

/** アプリの書いた通り道の情報。無い・読めないときは `null`。 */
function readEndpoint(dataDirectory) {
  try {
    const data = JSON.parse(fs.readFileSync(endpointFile(dataDirectory), "utf8"));
    if (typeof data?.endpoint !== "string" || typeof data?.token !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

/** そのプロセスが動いているか。 */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 権限が無いだけなら、動いてはいる。
    return error.code === "EPERM";
  }
}

const sameToken = (a, b) => {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/** 1 行の JSON を読み切る。 */
function readLine(socket, limit, onLine) {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > limit) {
      socket.destroy();
      return;
    }
    const end = buffer.indexOf("\n");
    if (end === -1) return;
    socket.removeAllListeners("data");
    onLine(buffer.slice(0, end));
  });
}

/**
 * アプリの側。通り道を開いて、情報のファイルを書く。
 *
 * @param {object} options
 * @param {string} options.dataDirectory 設定の置き場所
 * @param {(request: any) => Promise<any>} options.handle 合言葉の確かめを通った依頼を処理する
 * @param {(error: Error) => void} [options.onError]
 * @returns {Promise<{ endpoint: string, close: () => void }>}
 */
async function serveEndpoint({ dataDirectory, handle, onError = () => {} }) {
  const endpoint = endpointPath(dataDirectory);
  const token = crypto.randomBytes(32).toString("hex");
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    readLine(socket, MAX_REQUEST_BYTES, async (line) => {
      let response;
      try {
        const request = JSON.parse(line);
        if (!sameToken(request?.token, token)) throw new Error("合言葉が違います");
        response = { ok: true, result: await handle(request) };
      } catch (error) {
        response = {
          ok: false,
          error: {
            message: error.message,
            code: error.code ?? "ERROR",
            ...(error.detail ? { detail: error.detail } : {}),
          },
        };
      }
      socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  server.on("error", onError);
  // 前に落ちたアプリのソケットのファイルが残っていると開けない。
  if (process.platform !== "win32") fs.rmSync(endpoint, { force: true });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.off("error", reject);
      resolve(undefined);
    });
  });
  if (process.platform !== "win32") fs.chmodSync(endpoint, 0o600);
  fs.mkdirSync(dataDirectory, { recursive: true });
  const file = endpointFile(dataDirectory);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, endpoint, token }), { mode: 0o600 });
  fs.renameSync(temp, file);
  return {
    endpoint,
    close() {
      server.close();
      try {
        // 自分の書いたものだけを消す（あとから起動したアプリのものは残す）。
        if (readEndpoint(dataDirectory)?.token === token) fs.rmSync(file, { force: true });
      } catch {
        // 消せなくても、次に起動したアプリが書き直す。
      }
    },
  };
}

/**
 * CLI の側。起動中のアプリに頼む。アプリが起動していなければ `null`。
 *
 * @param {string} dataDirectory
 * @param {object} request
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<{ ok: boolean, result?: any, error?: { message: string, code: string, detail?: any } } | null>}
 * @throws アプリは動いているのに応答しないとき（`code: "APP_UNRESPONSIVE"`）
 */
async function requestApp(dataDirectory, request, { timeout = 15000 } = {}) {
  const info = readEndpoint(dataDirectory);
  if (!info || !isAlive(info.pid)) return null;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const socket = net.connect(info.endpoint);
    const unresponsive = (message) => {
      socket.destroy();
      settle(reject, Object.assign(new Error(message), { code: "APP_UNRESPONSIVE" }));
    };
    socket.setTimeout(timeout, () => unresponsive("アプリが応答しません（時間切れ）"));
    socket.on("error", (/** @type {NodeJS.ErrnoException} */ error) => {
      // 通り道が無い（アプリが閉じた直後など）なら、起動していないものとして扱う。
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") settle(resolve, null);
      else unresponsive(`アプリに届きませんでした（${error.message}）`);
    });
    socket.on("close", () => unresponsive("アプリが返事をせずに接続を閉じました"));
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ ...request, token: info.token })}\n`);
    });
    readLine(socket, MAX_REQUEST_BYTES, (line) => {
      try {
        settle(resolve, JSON.parse(line));
      } catch {
        unresponsive("アプリの返事を読めませんでした");
      }
      socket.end();
    });
  });
}

module.exports = { ENDPOINT_FILE, endpointPath, readEndpoint, isAlive, serveEndpoint, requestApp };
