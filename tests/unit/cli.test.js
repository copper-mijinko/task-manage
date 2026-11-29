import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { run, parseArgs, EXIT } = require("../../cli/tm.js");
const { appDataDirectory, userDataDirectory } = require("../../core/paths.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");

const node = (id, name, parents, extra = {}) => ({
  id,
  name,
  parents: parents.map((parent, order) => ({ id: parent, order })),
  createdAt: "2026-11-01",
  body: "",
  format: "markdown",
  tags: [],
  ...extra,
});

let base;
let workspace;
let env;

/** ワークスペースのファイルの一覧と中身（読むだけのコマンドが何も書かないことの確認用）。 */
function snapshot(dir) {
  const result = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else result[path.relative(dir, full)] = fs.readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return result;
}

async function tm(...argv) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    env,
    stdout: (text) => (out += text),
    stderr: (text) => (err += text),
  });
  const parse = (text) => (text.trim() ? JSON.parse(text) : null);
  return { code, out, err, json: () => parse(out), error: () => parse(err)?.error };
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-cli-"));
  workspace = path.join(base, "ws");
  writeWorkspaceFiles(
    workspace,
    [
      node("root", "WS", []),
      node("inbox", "Inbox", ["root"]),
      node("p1", "営業", ["root"]),
      node("p2", "開発", ["root"]),
      node("t1", "見積書を送る", ["p1"], { status: "Open", body: "A社に見積もりを送る" }),
      node("t2", "認証", ["p2"], {
        status: "Completed",
        tags: ["sec"],
        createdAt: "2026-11-05",
        completedAt: "2026-11-20T18:30:00+09:00",
      }),
      node("t3", "認証", ["p1"], { body: "営業の認証の手順" }),
      node("t4", "ログイン画面", ["t2", "p1"], { dueDate: "2026-12-01" }),
      node("t5", "古い案", ["p2"], { archived: true }),
    ],
    { inboxId: "inbox" }
  );
  const data = path.join(base, "data");
  fs.mkdirSync(data);
  fs.writeFileSync(
    path.join(data, "meta.json"),
    JSON.stringify({
      workspaces: [{ path: workspace, label: "テスト" }],
      activeWorkspace: workspace,
    })
  );
  env = { TASK_MANAGE_DATA_DIR: data };
});

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe("tm（読むコマンド）", () => {
  it("info はワークスペースの概要を JSON で返す", async () => {
    const result = await tm("info");
    expect(result.code).toBe(EXIT.OK);
    expect(result.json()).toMatchObject({
      workspace: { path: workspace, label: "テスト" },
      root: { id: "root" },
      inbox: { id: "inbox", name: "Inbox" },
      knowledge: null,
      nodes: 8,
      archived: 1,
    });
  });

  it("find は名前と本文から探し、要約を返す", async () => {
    const byBody = (await tm("find", "見積もり")).json();
    expect(byBody.map((item) => item.id)).toEqual(["t1"]);
    expect(byBody[0]).toMatchObject({
      name: "見積書を送る",
      path: "営業/見積書を送る",
      file: "p1/t1/_index.md",
      parents: [{ id: "p1", name: "営業" }],
      status: "Open",
    });
    expect((await tm("find", "認証")).json().map((item) => item.id)).toEqual(["t2", "t3"]);
    expect((await tm("find", "認証", "手順")).json().map((item) => item.id)).toEqual(["t3"]);
  });

  it("find は条件（タグ・ステータス・範囲・アーカイブ・並べ替え・件数・項目）で絞る", async () => {
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(await ids("--tag", "sec")).toEqual(["t2"]);
    expect(await ids("--status", "完了")).toEqual(["t2"]);
    expect(await ids("--in", "開発")).toEqual(["t4", "t2"]);
    expect(await ids("--in", "開発", "--depth", "1")).toEqual(["t2"]);
    expect(await ids("--name", "古い")).toEqual([]);
    expect(await ids("--name", "古い", "--archived")).toEqual(["t5"]);
    expect((await ids("--sort", "created"))[0]).toBe("t2");
    expect(await ids("--sort", "due", "--limit", "1")).toEqual(["t4"]);
    expect((await tm("find", "--tag", "sec", "--fields", "id,name")).json()).toEqual([
      { id: "t2", name: "認証" },
    ]);
  });

  it("find の場所: --in は複数（どれかの下）、--not-in はそのノードと下を除く（多親でも）", async () => {
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(await ids("--in", "営業", "--in", "開発", "--depth", "1")).toEqual([
      "t4",
      "t1",
      "t2",
      "t3",
    ]);
    expect(await ids("--in", "営業,開発/認証")).toEqual(["t4", "t1", "t3"]);
    // t4 は営業の下にもあるが、開発の下にもあるので除く。
    expect(await ids("--not-in", "開発", "--not-in", "inbox")).toEqual(["p1", "t1", "t3"]);
  });

  it('find の項目: --match で名前・タグ・本文を選び、"…" で空白を含む語を探す', async () => {
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(await ids("認証", "--match", "body")).toEqual(["t3"]);
    expect(await ids("認証", "--match", "name")).toEqual(["t2", "t3"]);
    expect(await ids("sec", "--match", "name,body")).toEqual([]);
    expect(await ids("sec", "--match", "tags")).toEqual(["t2"]);
    expect(await ids('"認証の 手順"')).toEqual([]);
    expect(await ids('"認証の手順"')).toEqual(["t3"]);
    expect((await tm("find", "x", "--match", "title")).code).toBe(EXIT.USAGE);
  });

  it("find の日付: 範囲（両端を含む）と空の項目、today・+7d", async () => {
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(await ids("--due-after", "2026-12-01", "--due-before", "2026/12/01")).toEqual(["t4"]);
    expect(await ids("--due-after", "2026-12-02")).toEqual([]);
    expect(await ids("--created-after", "2026-11-05")).toEqual(["t2"]);
    expect(await ids("--created-before", "2026-11-04", "--in", "開発")).toEqual(["t4"]);
    expect(await ids("--without", "status,tags", "--in", "営業")).toEqual(["t4", "t3"]);
    expect(await ids("--due-before", "today", "--created-after", "2026-11-05")).toEqual([]);
    expect((await tm("find", "--due-before", "+7d")).code).toBe(EXIT.OK);
    expect((await tm("find", "--due-before", "12/1")).code).toBe(EXIT.USAGE);
    expect((await tm("find", "--without", "name")).code).toBe(EXIT.USAGE);
  });

  it("--body で本文つき（find・children）、--body-max で切る。件数で打ち切ったら warning", async () => {
    const found = (await tm("find", "見積", "--body", "--fields", "id,body")).json();
    expect(found).toEqual([{ id: "t1", body: expect.stringContaining("A社に見積もりを送る") }]);
    const children = (
      await tm("children", "営業", "--body", "--body-max", "3", "--fields", "id,body")
    ).json();
    expect(children).toContainEqual({ id: "t3", body: "営業の…" });
    const limited = await tm("find", "--limit", "2");
    expect(limited.json()).toHaveLength(2);
    expect(JSON.parse(limited.err).warning).toContain("2 件で打ち切りました");
    expect((await tm("find", "--limit", "50")).err).toBe("");
  });

  it("--status active は終わっていないもの全部、open は未着手だけ", async () => {
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(await ids("--status", "open")).toEqual(["t1"]);
    expect(await ids("--status", "active")).toEqual(["t1"]);
    expect(await ids("--status", "未完了,完了")).toEqual(["t1", "t2"]);
  });

  it("完了の日時を返し、完了日の範囲・新しい順で探せる", async () => {
    expect((await tm("show", "t2")).json().completed).toBe("2026-11-20T18:30:00+09:00");
    const ids = async (...argv) => (await tm("find", ...argv)).json().map((item) => item.id);
    expect(
      await ids("--completed-after", "2026-11-20", "--completed-before", "2026-11-20")
    ).toEqual(["t2"]);
    expect(await ids("--completed-after", "2026-11-21")).toEqual([]);
    expect((await ids("--sort", "completed"))[0]).toBe("t2");
  });

  it("tags は使われているタグと件数、info は登録済みのワークスペースを返す", async () => {
    expect((await tm("tags")).json()).toEqual([{ tag: "sec", count: 1 }]);
    expect((await tm("info")).json().workspaces).toEqual([
      { label: "テスト", path: workspace, active: true },
    ]);
  });

  it("tree --depth all は全体、--with は各ノードに項目を足し、多親は 2 か所目を repeat にする", async () => {
    const tree = (await tm("tree", "--depth", "all", "--with", "tags,parents,body")).json();
    const flat = [];
    const walk = (item) => {
      flat.push(item);
      item.children.forEach(walk);
    };
    walk(tree);
    const t2 = flat.filter((item) => item.id === "t2");
    expect(t2).toHaveLength(1);
    expect(t2[0]).toMatchObject({ tags: ["sec"], parents: [{ id: "p2" }], body: "" });
    // t4 は営業と開発/認証の両方にある。中身（子）は無いので repeat は付かない葉。
    expect(flat.filter((item) => item.id === "t4")).toHaveLength(2);
    expect((await tm("tree", "--with", "size")).code).toBe(EXIT.USAGE);
  });

  it("ノードは id・別名・経路で指せる", async () => {
    expect((await tm("show", "t4")).json().id).toBe("t4");
    expect((await tm("show", "inbox")).json()).toMatchObject({ id: "inbox", kind: "inbox" });
    expect((await tm("show", "開発/認証")).json().id).toBe("t2");
    expect((await tm("show", "営業/認証")).json().id).toBe("t3");
    expect((await tm("show", "認証/ログイン画面")).json().id).toBe("t4");
  });

  it("名前が複数に当たるときは選ばずに候補を返す（終了コード 4）", async () => {
    const result = await tm("show", "認証");
    expect(result.code).toBe(EXIT.AMBIGUOUS);
    expect(result.out).toBe("");
    expect(result.error()).toMatchObject({
      code: "AMBIGUOUS",
      candidates: [
        { id: "t3", path: "営業/認証" },
        { id: "t2", path: "開発/認証" },
      ],
    });
  });

  it("見つからない・使い方の誤りは終了コードで分かる", async () => {
    expect((await tm("show", "無い")).code).toBe(EXIT.NOT_FOUND);
    expect((await tm("show", "knowledge")).code).toBe(EXIT.NOT_FOUND);
    expect((await tm("show")).code).toBe(EXIT.USAGE);
    expect((await tm("nope")).code).toBe(EXIT.USAGE);
    expect((await tm("find", "--limit", "x")).code).toBe(EXIT.USAGE);
    expect((await tm("find", "--sort", "size")).code).toBe(EXIT.USAGE);
    expect((await tm()).code).toBe(EXIT.USAGE);
    expect((await tm("help")).code).toBe(EXIT.OK);
  });

  it("show --body は本文も返す", async () => {
    expect((await tm("show", "t1")).json()).not.toHaveProperty("body");
    expect((await tm("show", "t1", "--body")).json().body).toContain("A社に見積もりを送る");
  });

  it("children・parents・path は多親をそのまま返す", async () => {
    expect((await tm("children", "営業")).json().map((item) => item.id)).toEqual([
      "t1",
      "t3",
      "t4",
    ]);
    expect((await tm("parents", "t4")).json().map((item) => item.id)).toEqual(["t2", "p1"]);
    expect((await tm("path", "t4")).json()).toEqual({
      id: "t4",
      path: ["開発", "認証", "ログイン画面"],
    });
    expect((await tm("children", "開発", "--archived")).json().map((item) => item.id)).toEqual([
      "t2",
      "t5",
    ]);
  });

  it("tree は深さで打ち切り、残りの数を添える", async () => {
    const tree = (await tm("tree", "--depth", "1")).json();
    expect(tree.id).toBe("root");
    expect(tree.children.map((item) => item.name)).toEqual(["Inbox", "営業", "開発"]);
    expect(tree.children[1]).toMatchObject({ children: [], more: 3 });
  });

  it("--ndjson は 1 行 1 件、--pretty は人が読む形", async () => {
    const ndjson = (await tm("find", "認証", "--ndjson")).out.trim().split("\n");
    expect(ndjson.map((line) => JSON.parse(line).id)).toEqual(["t2", "t3"]);
    expect((await tm("path", "t4", "--pretty")).out).toBe("開発 / 認証 / ログイン画面\n");
    const tree = (await tm("tree", "開発", "--pretty")).out;
    expect(tree).toContain("開発  p2\n  認証 [Completed]  t2\n    ログイン画面  t4");
    const ambiguous = await tm("show", "認証", "--pretty");
    expect(ambiguous.err).toContain("営業/認証  t3");
  });

  it("アプリに登録されたワークスペースだけを扱う", async () => {
    expect((await tm("info", "--ws", "テスト")).json().workspace.path).toBe(workspace);
    expect((await tm("info", "--ws", workspace)).code).toBe(EXIT.OK);
    const other = await tm("info", "--ws", base);
    expect(other.code).toBe(EXIT.NOT_FOUND);
    expect(other.error().registered).toEqual([{ label: "テスト", path: workspace }]);
  });

  it("読むコマンドはワークスペースのファイルを変えない", async () => {
    const before = snapshot(workspace);
    for (const argv of [["info"], ["find", "認証"], ["show", "t1", "--body"], ["tree"]])
      await tm(...argv);
    expect(snapshot(workspace)).toEqual(before);
  });
});

describe("parseArgs", () => {
  it("--key value・--key=value・フラグ・繰り返し・-- を読む", () => {
    expect(
      parseArgs(["a", "--tag", "x", "--tag=y", "--pretty", "--", "--b"], new Set(["pretty"]))
    ).toEqual({ positional: ["a", "--b"], options: { tag: ["x", "y"], pretty: true } });
  });
});

describe("appDataDirectory", () => {
  it("TASK_MANAGE_DATA_DIR・ポータブル版・利用者データ領域・開発の順に決める", () => {
    expect(appDataDirectory({ env: { TASK_MANAGE_DATA_DIR: "/x" } })).toEqual({
      directory: "/x",
      kind: "custom",
    });
    const exeDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-exe-"));
    try {
      const execPath = path.join(exeDir, "task-manage.exe");
      const packaged = { env: {}, isPackaged: true, execPath, platform: "linux", homedir: "/h" };
      expect(appDataDirectory(packaged)).toEqual({
        directory: path.join("/h", ".config", "task-manage"),
        kind: "user",
      });
      fs.mkdirSync(path.join(exeDir, "data"));
      expect(appDataDirectory(packaged)).toEqual({
        directory: path.join(exeDir, "data"),
        kind: "portable",
      });
    } finally {
      fs.rmSync(exeDir, { recursive: true, force: true });
    }
    expect(appDataDirectory({ env: {}, devDirectory: "/dev" })).toEqual({
      directory: "/dev",
      kind: "dev",
    });
  });

  it("Windows は %APPDATA%\\task-manage（アプリの userData と同じ）", () => {
    expect(
      userDataDirectory({ env: { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, platform: "win32" })
    ).toBe(path.join("C:\\Users\\a\\AppData\\Roaming", "task-manage"));
  });
});
