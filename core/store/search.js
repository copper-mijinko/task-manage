/**
 * 全文検索（タイトル・本文・添付ファイル名）。索引（`file-index.js`）を、読み込んだグラフに
 * そろえてから探す。前に登録したあと変わったノードだけ、本文を読んで登録し直す。
 */
const fs = require("fs");
const { READ_CONCURRENCY, mapLimit } = require("../concurrency");
const { bodyFromText, fileOfLocation, plainText } = require("./body");
const { sha1 } = require("./loader");
const { normalize } = require("../query");
const { withIndex, signatureOf, headOf } = require("./file-index");

/** まとめて登録する数（登録のあいだ、ほかの処理を止めすぎない）。 */
const BATCH = 64;

/** 本文に埋め込まれた画像のデータ。探す文字ではなく、大きいので登録しない。 */
const EMBEDDED = /data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g;

const relOf = (location) => (location.dir ? `${location.dir}/${location.file}` : location.file);

/** 登録するタイトルと添付ファイル名（本文はファイルが変わったかで見分ける）。 */
function namesOf(node) {
  const title = normalize(node.name);
  const files = (node.attachments ?? []).map((item) => normalize(item.name)).join("\n");
  return { title, files, stamp: sha1(`${title}\0${files}`) };
}

/**
 * 索引をグラフにそろえる。
 * @param {import("./file-index").FileIndex} index
 * @param {string} workspacePath
 * @param {any} graph
 * @param {Map<string, { dir: string, file: string, memo?: boolean }>} locations
 * @param {Iterable<string>} ids 確かめるノード
 * @param {boolean} force 控えの印を信用しない（アプリが書いたノード）
 */
async function register(index, workspacePath, graph, locations, ids, force) {
  const rows = force ? new Map() : index.rows();
  const targets = [];
  for (const id of ids) {
    const node = graph.nodes[id];
    const location = locations.get(id);
    if (!node || !location) continue;
    const rel = relOf(location);
    const row = rows.get(rel);
    const names = namesOf(node);
    if (row?.sig && row.indexed === `${row.sig}|${names.stamp}`) continue;
    targets.push({ node, location, rel, names });
  }
  for (let at = 0; at < targets.length; at += BATCH) {
    const items = [];
    await mapLimit(targets.slice(at, at + BATCH), READ_CONCURRENCY, async (target) => {
      const { node, location, rel, names } = target;
      const file = fileOfLocation(workspacePath, location);
      let stat;
      let text;
      try {
        // 印を先に取る（読んでいる間に変わったら、次に印が合わず読み直す）。
        stat = await fs.promises.stat(file);
        text = await fs.promises.readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw new Error(`本文を読めませんでした: ${rel}（${error.message}）`, { cause: error });
      }
      const sig = signatureOf(stat);
      items.push({
        rel,
        sig,
        head: headOf(text),
        indexed: sig ? `${sig}|${names.stamp}` : null,
        title: names.title,
        body: normalize(plainText(bodyFromText(text, node, location).body).replace(EMBEDDED, "")),
        files: names.files,
      });
    });
    index.saveSearch(items);
  }
}

/**
 * 語ごとに、それを含むノードを返す。索引を使えなければ null。
 *
 * @param {{ workspacePath: string, graph: any, locations: Map<string, any> }} source
 * @param {string[]} words 正規化済みの語
 * @param {{ columns?: string[], changed?: Set<string>, whole?: boolean }} [options]
 *   columns: title・body・files。changed: 読み込んだあとに書いたノード（必ず登録し直す）。
 *   whole: 読み込んだノードを全部確かめる（前に確かめていれば要らない）
 * @returns {Promise<Map<string, Set<string>> | null>}
 */
async function searchNodes({ workspacePath, graph, locations }, words, options = {}) {
  return withIndex(workspacePath, async (index) => {
    const changed = options.changed ?? new Set();
    if (options.whole ?? true) {
      const rest = [...locations.keys()].filter((id) => !changed.has(id));
      await register(index, workspacePath, graph, locations, rest, false);
    }
    await register(index, workspacePath, graph, locations, changed, true);
    const ids = new Map([...locations].map(([id, location]) => [relOf(location), id]));
    /** @type {Map<string, Set<string>>} */
    const hits = new Map();
    for (const word of new Set(words)) {
      const found = new Set();
      for (const rel of word ? index.find(word, options.columns) : []) {
        const id = ids.get(rel);
        if (id) found.add(id);
      }
      hits.set(word, found);
    }
    return hits;
  });
}

module.exports = { searchNodes };
