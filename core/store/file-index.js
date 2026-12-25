/**
 * ワークスペースの索引（SQLite）。`docs/performance.md` § 3.1。
 *
 * OneDrive などの上のファイルは、開くだけで遅い。前に読んだものを、アプリのデータの
 * 置き場所（同期されない）の `index/<パスの sha1>.db` に控え、変わったファイルだけを開く。
 *
 * - `files`: ファイルごとの印（大きさ・更新日時・ino）と frontmatter
 * - `search`: 全文検索（FTS5）。タイトル・本文・添付ファイル名を 2 文字ずつ区切って入れる
 *
 * 正本は Markdown のままで、索引は消えても作り直せる。開けない・壊れているときは、索引
 * なしの動作（全部読む）に戻る。保存の前の照合（`writer.js`）には使わない。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { splitFrontmatterRaw } = require("./frontmatter");

/** 表の形を変えたら増やす（古い索引は捨てて作り直す）。 */
const VERSION = 1;
/** 更新からこれだけたっていないファイルは信用しない（同じ時刻のうちの書き換えを見逃さない）。 */
const RACY_MS = 2000;
/** ほかのプロセスが書いているときに待つ時間。 */
const BUSY_MS = 1000;
const COLUMNS = ["title", "body", "files"];

/** @type {string | null} */
let indexRoot = null;
let warn = (/** @type {string} */ _message) => {};

/**
 * 索引の置き場所を決める。null なら使わない。
 * @param {string | null} dir
 * @param {{ onWarn?: (message: string) => void }} [options]
 */
function setIndexRoot(dir, { onWarn } = {}) {
  indexRoot = dir && process.env.TASK_MANAGE_INDEX !== "off" ? dir : null;
  if (onWarn) warn = onWarn;
}

/** `node:sqlite` を読む（実験的機能の警告を、CLI の標準エラーに混ぜない）。 */
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = /** @type {any} */ (
    (warning, ...rest) => {
      if (!String(warning?.message ?? warning).includes("SQLite"))
        /** @type {any} */ (original).call(process, warning, ...rest);
    }
  );
  try {
    return require("node:sqlite");
  } finally {
    process.emitWarning = original;
  }
}

function indexFile(workspacePath) {
  const resolved = path.resolve(workspacePath);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return path.join(
    /** @type {string} */ (indexRoot),
    `${crypto.createHash("sha1").update(key).digest("hex")}.db`
  );
}

/** ファイルが変わったかの印。更新したばかりなら null（控えない）。 */
function signatureOf(stat, now = Date.now()) {
  if (Math.max(stat.mtimeMs, stat.ctimeMs) > now - RACY_MS) return null;
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
}

/** 控えてよい frontmatter（全文を読んだときと同じに読めるものだけ）。 */
function headOf(text) {
  if (text.startsWith("\uFEFF")) return null;
  return splitFrontmatterRaw(text).head || null;
}

// ── 2 文字ずつの区切り ────────────────────────────────────────────────

const code = (char) => /** @type {number} */ (char.codePointAt(0)).toString(36);

/**
 * 文字を 1 文字ずつずらした 2 文字の組にする。記号も失わないよう、番号で書く。
 * 最後の文字は、終わりの印との組にする（1 文字の語でも当たるように）。
 */
function gramsOf(text) {
  const codes = Array.from(text, code);
  return codes.map((value, i) => `x${value}y${codes[i + 1] ?? "0"}`).join(" ");
}

/** 語（正規化済み）を探す FTS5 の式。組が続いて並ぶところだけに当たるので、部分一致と同じ。 */
function queryOf(word, columns) {
  const codes = Array.from(word, code);
  const phrase =
    codes.length === 1
      ? `"x${codes[0]}y" *`
      : `"${codes
          .slice(0, -1)
          .map((value, i) => `x${value}y${codes[i + 1]}`)
          .join(" ")}"`;
  return `{${columns.join(" ")}} : ${phrase}`;
}

// ── 開く ─────────────────────────────────────────────────────────────

const SCHEMA = `
  CREATE TABLE files (
    id INTEGER PRIMARY KEY,
    rel TEXT NOT NULL UNIQUE,
    sig TEXT,
    head TEXT,
    indexed TEXT
  );
  CREATE VIRTUAL TABLE search USING fts5(
    ${COLUMNS.join(", ")}, content='', contentless_delete=1, tokenize='unicode61'
  );
  PRAGMA user_version = ${VERSION};
`;

function openDatabase(file) {
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA journal_mode = WAL;`);
    db.exec("PRAGMA synchronous = NORMAL");
    const version = () => Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version() === 0)
      transaction(db, () => {
        // 待っている間に、ほかのプロセスが作り終えていることがある。
        if (version() === 0) db.exec(SCHEMA);
      });
    if (version() !== VERSION)
      throw Object.assign(new Error("索引の版が違います"), { stale: true });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // 失敗の種類によっては、もう取り消されている。
    }
    throw error;
  }
}

/** 壊れている（SQLITE_CORRUPT・SQLITE_NOTADB）か、版が違う。作り直せば直る。 */
const rebuildable = (error) => error.stale || [11, 26].includes(Number(error.errcode) & 0xff);

function removeDatabase(file) {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${file}${suffix}`, { force: true });
}

/**
 * 索引を開いて使い、閉じる。使えなければ null を返す（呼ぶ側は索引なしで続ける）。
 *
 * @template T
 * @param {string} workspacePath
 * @param {(index: FileIndex) => T | Promise<T>} fn
 * @returns {Promise<T | null>}
 */
async function withIndex(workspacePath, fn) {
  if (!indexRoot) return null;
  let file = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let db;
    try {
      file = indexFile(workspacePath);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      db = openDatabase(file);
      return await fn(new FileIndex(db));
    } catch (/** @type {any} */ error) {
      // 索引の外の失敗（ファイルを読めないなど）は、そのまま伝える。
      if (!error.stale && error.code !== "ERR_SQLITE_ERROR" && db) throw error;
      closeQuietly(db);
      db = undefined;
      if (attempt === 0 && rebuildable(error)) {
        try {
          removeDatabase(file);
          continue;
        } catch {
          // ほかのプロセスが開いている。今回は使わない。
        }
      }
      warn(`索引を使えないので、ファイルを直接読みます: ${error.message}`);
      return null;
    } finally {
      closeQuietly(db);
    }
  }
  return null;
}

/**
 * 控えてあるファイル（`FileIndex.rows`）。索引がまだ無ければ空を返し、ここでは作らない
 * （最初の起動で、画面が出るのを待たせない）。使えなければ null。
 */
async function savedRows(workspacePath) {
  if (!indexRoot) return null;
  if (!fs.existsSync(indexFile(workspacePath))) return new Map();
  return withIndex(workspacePath, (index) => index.rows());
}

function closeQuietly(db) {
  try {
    db?.close();
  } catch {
    // もう閉じている。
  }
}

class FileIndex {
  constructor(db) {
    this.db = db;
  }

  /**
   * 控えてあるファイル。
   * @returns {Map<string, { sig: string | null, head: string | null, indexed: string | null }>}
   */
  rows() {
    const rows = this.db.prepare("SELECT rel, sig, head, indexed FROM files").all();
    return new Map(rows.map((row) => [String(row.rel), /** @type {any} */ (row)]));
  }

  /**
   * 読み込みの結果を控える。
   * @param {{ rel: string, sig: string | null, head: string | null }[]} changed 読み直したもの
   * @param {string[]} gone 無くなったもの
   */
  saveFiles(changed, gone) {
    if (!changed.length && !gone.length) return;
    const put = this.db.prepare(
      `INSERT INTO files (rel, sig, head) VALUES (?, ?, ?)
       ON CONFLICT (rel) DO UPDATE SET sig = excluded.sig, head = excluded.head, indexed = NULL`
    );
    transaction(this.db, () => {
      for (const { rel, sig, head } of changed) put.run(rel, sig, head);
      this.remove(gone);
    });
  }

  remove(rels) {
    const drop = this.db.prepare(
      "DELETE FROM search WHERE rowid IN (SELECT id FROM files WHERE rel = ?)"
    );
    const forget = this.db.prepare("DELETE FROM files WHERE rel = ?");
    for (const rel of rels) {
      drop.run(rel);
      forget.run(rel);
    }
  }

  /**
   * 検索に登録する（前の登録は置き換える）。
   * @param {{ rel: string, sig: string | null, head: string | null, indexed: string | null,
   *   title: string, body: string, files: string }[]} items 文字は正規化済み
   */
  saveSearch(items) {
    const put = this.db.prepare(
      `INSERT INTO files (rel, sig, head, indexed) VALUES (?, ?, ?, ?)
       ON CONFLICT (rel) DO UPDATE SET sig = excluded.sig, head = excluded.head,
         indexed = excluded.indexed
       RETURNING id`
    );
    const drop = this.db.prepare("DELETE FROM search WHERE rowid = ?");
    const add = this.db.prepare(
      "INSERT INTO search (rowid, title, body, files) VALUES (?, ?, ?, ?)"
    );
    transaction(this.db, () => {
      for (const item of items) {
        const { id } = put.get(item.rel, item.sig, item.head, item.indexed);
        drop.run(id);
        add.run(id, gramsOf(item.title), gramsOf(item.body), gramsOf(item.files));
      }
    });
  }

  /**
   * 語を含むファイル。
   * @param {string} word 正規化済み（空でないこと）
   * @param {string[]} [columns] title・body・files
   * @returns {string[]} ワークスペースからの相対パス
   */
  find(word, columns = COLUMNS) {
    return this.db
      .prepare("SELECT rel FROM files WHERE id IN (SELECT rowid FROM search WHERE search MATCH ?)")
      .all(queryOf(word, columns))
      .map((row) => String(row.rel));
  }
}

module.exports = { setIndexRoot, withIndex, savedRows, signatureOf, headOf, FileIndex };
