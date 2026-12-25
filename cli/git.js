/**
 * `tm git` — 変更の記録（内部の git リポジトリ。`docs/history.md`）を、git と同じ
 * 書き方で読む・戻す。
 *
 * git をそのまま呼べるようにはしない。使えるのは下の決まったサブコマンドとオプション
 * だけで、値は 1 つの引数（`--since=…` の形など）として git に渡す。時点の指定は
 * 形を確かめてからハッシュにし、ノードの指定はパスに直してから渡す。
 *
 * - 読む: log・tree・show・diff・grep・status・tag（一覧）
 * - 書く: commit（待っている変更をいま記録する）・tag（名前を付ける）・restore・revert
 *
 * 読む前に、記録をいまのファイルにそろえる（外の変更・時間切れの待ちを記録する）。
 * 記録を待っている変更（同じ人の続きの変更）は、切れ目が来るまで記録しない。
 * `status` と、時点を挙げない `diff` は、記録していない変更そのものを見るので、そろえない。
 */
const path = require("path");
const history = require("../core/history/repo");
const { runGit } = require("../core/history/git");

const VERSION_NOTE = "tm git は、git と同じ書き方の一部だけを受け付けます（tm git help）";

const GIT_HELP = `tm git — 変更の記録を git と同じ書き方で読む・戻す

ワークスペースの変更は、アプリのデータの置き場所の内部の git リポジトリに記録される。
利用者のワークスペースの .git には触れない。記録は消さない（戻すのも 1 件の記録として足す）。

記録の切れ目: 同じ人（画面・CLI の --actor ごと）の続きの変更は 1 件にまとめ、次のときに記録する。
  ・書いた人が変わった（画面 → CLI、Claude → Codex など）
  ・アプリの外での変更が見つかった（外の変更は、それだけで 1 件）
  ・最後の変更から 5 分たった・最初の変更から 30 分たった
  ・tm git commit・tag・restore・revert の前、アプリを閉じる前

  tm git log [<時点>] [-n <数>] [--oneline] [--since=<日時>] [--until=<日時>]
             [--author=<名前>] [--grep=<文字>] [-S<文字>] [-G<正規表現>]
             [--under=<ノード>] [-- <ノード>...]
  tm git tree [-n <数>] [--since=…] [--author=…] [--under=<ノード>] [-- <ノード>...]
                         記録の流れを、見出し・誰が・どこから・何件で 1 行ずつ。
                         ↩ は戻した記録（どの時点へ）、⊘ は取り消した記録
  tm git show [<時点>] [--stat] [-p]      記録 1 件（変わったノードの一覧。-p で本文の差分）
  tm git show <時点>:<ノード>             その時点のノードのファイル（Markdown）
  tm git diff [<時点> [<時点>]] [--stat | --name-status | --nodes] [-U<n>] [--word-diff]
             [-- <ノード>...]
                         時点を挙げなければ、まだ記録していない変更。1 つなら、その時点と
                         いま。--nodes はノードごと（増えた・消えた・変わった欄）
  tm git grep [-F] [-E] [-i] [-w] [-e] <文字> [<時点>]   その時点の Markdown の中を探す
  tm git status                            まだ記録していない変更（記録を待っている変更も）
  tm git commit [-m <見出し>]              記録を待っている変更を、いま 1 件の記録にする
                                           （作業の区切りに。-m で見出しを決める）
  tm git tag [-l]                          名前を付けた時点の一覧
  tm git tag <名前> [<時点>] [-m <説明>]   時点に名前を付ける（大きな整理の前に）
  tm git restore --source=<時点> [--under=<ノード>] [--dry-run] [-- <ノード>...]
                         その時点の姿に戻す。--under はそのノードの配下（子孫すべて）だけ、
                         ノードを挙げればそのノードだけ。戻すのも 1 件の記録になり、アプリの
                         「元に戻す」（Ctrl+Z）の 1 段にもなる。戻したのを戻すには、戻す前の
                         時点（tm git tree の 1 つ下）へ restore
  tm git revert <時点> [--under=<ノード>] [--dry-run]
                         その記録の変更だけを取り消す（--under でそのノードの配下の分だけ）。
                         その後に同じノードが変わっていれば断る

配下: 親子のつながりで決める（ファイルの場所ではない）。log・tree は、配下のノードのファイルと、
      配下へ入れた・配下から出したノードに触れた記録を出す。いま・その時点のどちらかで配下に
      いたノードが対象。配下の外の親から外れる・外の親に入るノードは、結果の「配下の外にも
      影響」に出る（--dry-run で先に確かめられる）
時点: ハッシュ（4 桁以上）・HEAD・latest・タグの名前、後ろに ~<n>（n 件前）・^ を付けられる。
      @{<日時>}（その日時の時点。例 @{2026-12-01 09:00}・@{yesterday}）
ノード: id・名前・経路（tm の指定と同じ）。いまは無いノードは id で指す
出力: 既定は git と同じ形の文字。--json で JSON。--actor・--reason は書く操作の記録に残す
使えないもの: checkout・reset・branch・merge・rebase・stash・clean・config・gc・push・pull
      など（記録は一本道で、消す操作はない）`;

class GitCliError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const usage = (message) => new GitCliError("USAGE", `${message}（${VERSION_NOTE}）`);

/**
 * git の書き方の引数を読む。`spec` は、受け付けるオプションと値を取るか。
 * `-n5`・`-n 5`・`-5`・`--max-count=5`、`-S<文字>`・`-U3` のような git の書き方を受け付ける。
 * @param {string[]} argv
 * @param {Record<string, "flag" | "value">} spec
 */
function parseGitArgs(argv, spec) {
  /** @type {Record<string, any>} */
  const options = {};
  const positional = [];
  /** @type {string[]} */
  let paths = [];
  const set = (key, value) => {
    if (!(key in spec)) throw usage(`使えないオプションです: ${key}`);
    if (spec[key] === "flag") {
      if (value !== undefined) throw usage(`${key} は値を取りません`);
      options[key] = true;
    } else {
      if (value === undefined || value === "") throw usage(`${key} に値がありません`);
      options[key] = value;
    }
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      paths = argv.slice(index + 1);
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const key = eq === -1 ? arg : arg.slice(0, eq);
      if (eq !== -1) set(key, arg.slice(eq + 1));
      else if (spec[key] === "value") {
        if (argv[index + 1] === undefined) throw usage(`${key} に値がありません`);
        set(key, argv[index + 1]);
        index += 1;
      } else set(key, undefined);
      continue;
    }
    if (/^-\d+$/.test(arg) && "-n" in spec) {
      set("-n", arg.slice(1));
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const key = arg.slice(0, 2);
      const attached = arg.slice(2);
      if (spec[key] === "value") {
        if (attached) set(key, attached);
        else {
          if (argv[index + 1] === undefined) throw usage(`${key} に値がありません`);
          set(key, argv[index + 1]);
          index += 1;
        }
      } else if (spec[key] === "flag" && !attached) set(key, undefined);
      else if (spec[key] === "flag") {
        // -Fi のようにまとめたもの。
        for (const letter of arg.slice(1)) set(`-${letter}`, undefined);
      } else throw usage(`使えないオプションです: ${arg}`);
      continue;
    }
    positional.push(arg);
  }
  return { options, positional, paths };
}

const count = (value, name) => {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1000000)
    throw usage(`${name} には 0 以上の整数を指定してください`);
  return number;
};

/** 日時の値（`--since` など）。1 つの引数として渡すので、文字の種類だけを確かめる。 */
const dateValue = (value, name) => {
  if (value === undefined) return undefined;
  if (!/^[\p{L}\p{N} :.\-+/T,]{1,60}$/u.test(String(value)))
    throw usage(`${name} の日時の書き方が分かりません: ${value}`);
  return String(value);
};

const pad = (n) => String(n).padStart(2, "0");
/** ISO の日時を、その場所の時刻で `YYYY-MM-DD HH:MM:SS +09:00` にする。 */
function localTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso ?? "");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  );
}

/** 「3 分前」の形。 */
function relativeTime(iso, now = Date.now()) {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "いま";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 時間前`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)} 日前`;
  return localTime(iso).slice(0, 10);
}

const ORIGIN_LABEL = {
  start: "始まり",
  gui: "画面",
  cli: "CLI",
  external: "外の変更",
};

/**
 * @param {any} ctx tm の `openContext` の結果（`ctx.git` に記録の操作を足したもの）
 */
function createGitCommand(ctx) {
  const { git } = ctx;

  /** 時点の指定をハッシュにする。 */
  async function rev(repo, text) {
    try {
      return await history.resolveRev(repo, text);
    } catch (error) {
      throw new GitCliError(error.code ?? "ERROR", error.message);
    }
  }

  /** ノードの指定を id にする（いまは無いノードは id のまま）。 */
  async function nodeId(text) {
    await ctx.load?.();
    try {
      return ctx.ref(text);
    } catch (error) {
      if (error.code === "NOT_FOUND" && /^[A-Za-z0-9_.-]{1,120}$/.test(text)) return text;
      throw error;
    }
  }

  /**
   * ノードのファイルを指すパス指定。いま・挙げた時点・それでも無ければ記録の中から探す。
   */
  async function pathspecsFor(repo, nodes, revs) {
    const specs = [];
    for (const text of nodes) {
      const id = await nodeId(text);
      let found = await history.nodePathspecs(repo, ["HEAD", ...revs], id);
      if (!found.length) {
        // 親（%P）も一緒にもらう（記録ごとに git を呼ばない）。
        const { stdout } = await runGit(repo, [
          "log",
          "--format=%H %P",
          `-Sid: ${id}`,
          history.BRANCH,
          "--",
        ]);
        const lines = stdout.split("\n").filter(Boolean).slice(0, 5);
        const commits = lines.map((line) => line.split(" ")[0]);
        const parents = lines.map((line) => line.split(" ")[1]).filter(Boolean);
        found = await history.nodePathspecs(repo, [...commits, ...parents], id);
      }
      if (!found.length) throw new GitCliError("NOT_FOUND", `記録にないノードです: ${text}`);
      specs.push(...found);
    }
    return [...new Set(specs)];
  }

  /**
   * 記録が、ノードの配下（いまの親子のつながりで、子孫すべて）に触れたか。
   * - 配下のノードのファイル・配下のフォルダーの中のファイルが変わった
   *   （ファイルは作ったあと動かないので、配下のフォルダーで作って外へ移したノードも当たる）
   * - 変わったノードの親（その記録の前か後）が配下のノード（配下へ入れた・配下から出した）
   */
  async function underMatcher(repo, text) {
    await ctx.load?.();
    const id = ctx.ref(text);
    const graph = ctx.graph;
    const children = new Map();
    for (const node of Object.values(graph.nodes))
      for (const link of /** @type {any} */ (node).parents ?? []) {
        if (!children.has(link.id)) children.set(link.id, []);
        children.get(link.id).push(/** @type {any} */ (node).id);
      }
    const ids = new Set();
    const queue = [id];
    while (queue.length) {
      const next = queue.shift();
      if (ids.has(next)) continue;
      ids.add(next);
      queue.push(...(children.get(next) ?? []));
    }
    const files = new Set();
    const dirs = [];
    const locations = ctx.loaded?.locations ?? new Map();
    for (const nodeId of ids) {
      const location = locations.get(nodeId);
      if (!location) continue;
      files.add([location.dir, location.file].filter(Boolean).join("/"));
      if (!location.memo && location.dir) dirs.push(`${location.dir}/`);
    }
    const inside = (rel) => files.has(rel) || dirs.some((dir) => rel.startsWith(dir));
    const markdownOf = (paths) => paths.filter((rel) => rel.toLowerCase().endsWith(".md"));
    /** 先に読んでおいた、記録ごとの前後の親（記録ごとに git を呼ばない）。 */
    const around = new Map();
    const touches = async ({ hash, paths, parent }) => {
      if (paths.some(inside)) return true;
      const markdown = markdownOf(paths);
      if (!markdown.length) return false;
      const parents =
        around.get(hash) ??
        (await history.parentsAround(repo, hash, markdown, { split: true, parent }));
      for (const { before, after } of parents.values())
        if ([...before, ...after].some((parent) => ids.has(parent))) return true;
      return false;
    };
    const prepare = async (commits) => {
      const items = commits
        .filter(({ hash, paths }) => !around.has(hash) && !paths.some(inside))
        .map(({ hash, parent, paths }) => ({ commit: hash, parent, rels: markdownOf(paths) }))
        .filter((item) => item.rels.length);
      if (!items.length) return;
      for (const [hash, parents] of await history.parentsAroundMany(repo, items))
        around.set(hash, parents);
    };
    return { touches, prepare };
  }

  /** @type {Record<string, "flag" | "value">} */
  const logSpec = {
    "-n": "value",
    "--max-count": "value",
    "--since": "value",
    "--after": "value",
    "--until": "value",
    "--before": "value",
    "--author": "value",
    "--grep": "value",
    "--oneline": "flag",
    "-S": "value",
    "-G": "value",
    "--under": "value",
  };

  async function readLog(argv, { tree = false } = {}) {
    const { options, positional, paths } = parseGitArgs(argv, logSpec);
    const repo = await git.readable();
    if (!repo) return { repo: null, commits: [] };
    if (positional.length > 1) throw usage("時点は 1 つだけ挙げてください");
    const start = positional[0] ? await rev(repo, positional[0]) : undefined;
    const commits = await history.log(repo, {
      limit: count(options["-n"] ?? options["--max-count"], "-n") ?? (tree ? 30 : undefined),
      since: dateValue(options["--since"] ?? options["--after"], "--since"),
      until: dateValue(options["--until"] ?? options["--before"], "--until"),
      author: options["--author"],
      grep: options["--grep"],
      pickaxe: options["-S"],
      pickaxeRegex: options["-G"],
      range: start,
      paths: paths.length ? await pathspecsFor(repo, paths, start ? [start] : []) : [],
      ...(options["--under"] ? await underMatcher(repo, options["--under"]) : {}),
    });
    return { repo, commits, oneline: Boolean(options["--oneline"]) };
  }

  /** `(HEAD -> main, tag: x)` の部分。 */
  const decoration = (commit, head) => {
    const parts = [];
    if (commit.hash === head) parts.push("HEAD -> main");
    for (const tag of commit.tags) parts.push(`tag: ${tag}`);
    return parts.length ? ` (${parts.join(", ")})` : "";
  };

  /** 戻した・取り消した・元に戻したの印。 */
  const marker = (commit) => {
    if (commit.restoreOf) return `↩ ${commit.restoreOf.slice(0, 7)} `;
    if (commit.revertOf) return `⊘ ${commit.revertOf.slice(0, 7)} `;
    return "";
  };

  async function headOf(repo) {
    return repo ? await history.headCommit(repo) : null;
  }

  const commands = {
    async log(argv) {
      const { repo, commits, oneline } = await readLog(argv);
      const head = await headOf(repo);
      return {
        json: commits,
        text: commits
          .map((commit) =>
            oneline
              ? `${commit.short}${decoration(commit, head)} ${marker(commit)}${commit.message}`
              : [
                  `commit ${commit.hash}${decoration(commit, head)}`,
                  `Author: ${commit.author} <${commit.origin ?? "?"}@task-manage>`,
                  `Date:   ${localTime(commit.at)}`,
                  "",
                  `    ${marker(commit)}${commit.message}`,
                  "",
                  `    ${ORIGIN_LABEL[commit.origin] ?? commit.origin ?? ""} · ${commit.nodes} ノード${commit.files > commit.nodes ? ` · ほかのファイル ${commit.files - commit.nodes}` : ""}`,
                  "",
                ].join("\n")
          )
          .join("\n")
          .replace(/\n+$/, ""),
      };
    },

    async tree(argv) {
      const { repo, commits } = await readLog(argv, { tree: true });
      const head = await headOf(repo);
      const now = Date.now();
      const lines = [];
      commits.forEach((commit, index) => {
        const origin = ORIGIN_LABEL[commit.origin] ?? commit.origin;
        const who = [
          commit.author !== origin ? commit.author : null,
          origin,
          relativeTime(commit.at, now),
          `${commit.nodes} ノード`,
        ]
          .filter(Boolean)
          .join(" · ");
        lines.push(
          `* ${commit.short}${decoration(commit, head)} ${marker(commit)}${commit.message}  — ${who}`
        );
        if (index < commits.length - 1) lines.push("|");
      });
      if (!commits.length) lines.push("（記録はまだありません）");
      return { json: commits, text: lines.join("\n") };
    },

    async show(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "--stat": "flag",
        "-p": "flag",
        "--patch": "flag",
        "--body": "flag",
      });
      const repo = await git.readable();
      if (!repo) throw new GitCliError("NOT_FOUND", "まだ記録がありません");
      const target = positional[0] ?? "HEAD";
      const colon = target.indexOf(":");
      if (colon > 0) {
        const commit = await rev(repo, target.slice(0, colon));
        const id = await nodeId(target.slice(colon + 1));
        const found = await history.nodeAt(repo, commit, id);
        if (!found)
          throw new GitCliError(
            "NOT_FOUND",
            `その時点には無いノードです: ${target.slice(colon + 1)}`
          );
        const [data] = (await history.readBlobs(repo, [`${commit}:${found.rel}`])).values();
        const { body, ...node } = found.node;
        return {
          json: { commit, file: found.rel, node, body, files: found.files },
          text: data ? data.toString("utf8").replace(/\n$/, "") : "",
        };
      }
      const commit = await rev(repo, target);
      const [info] = await history.log(repo, { limit: 1, range: commit, withChanges: true });
      const parent = info.parent;
      const base = parent ?? (await emptyTree(repo));
      // 親との違いは log でもらっている（最初の記録は空と比べるので聞き直す）。
      const diff = await history.diffNodes(
        repo,
        base,
        commit,
        parent ? { changes: info.changes } : {}
      );
      const head = await headOf(repo);
      const header = [
        `commit ${info.hash}${decoration(info, head)}`,
        `Author: ${info.author} <${info.origin ?? "?"}@task-manage>`,
        `Date:   ${localTime(info.at)}`,
        "",
        `    ${marker(info)}${info.message}`,
        ...(info.body ? ["", ...info.body.split("\n").map((line) => `    ${line}`)] : []),
        ...(info.plan ? ["", `    Plan: ${info.plan}（tm plan show ${info.short}）`] : []),
        "",
      ];
      let tail = nodeLines(diff);
      if (options["--stat"]) tail = [await history.patchText(repo, base, commit, { stat: true })];
      else if (options["-p"] || options["--patch"])
        tail = [...tail, "", await history.patchText(repo, base, commit)];
      return {
        json: { ...info, parent, ...diff },
        text: [...header, ...tail].join("\n").replace(/\n+$/, ""),
      };
    },

    async diff(argv) {
      const { options, positional, paths } = parseGitArgs(argv, {
        "--stat": "flag",
        "--name-status": "flag",
        "--nodes": "flag",
        "--word-diff": "flag",
        "-p": "flag",
        "--patch": "flag",
        "-U": "value",
        "--unified": "value",
      });
      if (positional.length > 2) throw usage("時点は 2 つまでです");
      const repo = positional.length ? await git.readable() : await git.current();
      if (!repo) throw new GitCliError("NOT_FOUND", "まだ記録がありません");
      let from;
      let to;
      if (positional.length === 0) {
        from = (await history.headCommit(repo)) ?? (await emptyTree(repo));
        to = await history.worktreeTree(repo);
      } else {
        from = await rev(repo, positional[0]);
        to = positional[1] ? await rev(repo, positional[1]) : await history.headCommit(repo);
      }
      const specs = paths.length ? await pathspecsFor(repo, paths, [from, to]) : [];
      const nodes = await history.diffNodes(repo, from, to);
      if (specs.length) {
        const ids = new Set(await Promise.all(paths.map(nodeId)));
        nodes.nodes = nodes.nodes.filter((entry) => ids.has(entry.id));
        nodes.files = [];
      }
      let text;
      if (options["--nodes"]) text = nodeLines(nodes).join("\n");
      else
        text = await history.patchText(repo, from, to, {
          paths: specs,
          stat: Boolean(options["--stat"]),
          nameStatus: Boolean(options["--name-status"]),
          context: count(options["-U"] ?? options["--unified"], "-U"),
          wordDiff: Boolean(options["--word-diff"]),
        });
      return { json: { from, to, ...nodes }, text: text.replace(/\n+$/, "") };
    },

    async grep(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "-e": "value",
        "-F": "flag",
        "-E": "flag",
        "-i": "flag",
        "-w": "flag",
        "--fixed-strings": "flag",
        "--extended-regexp": "flag",
        "--ignore-case": "flag",
        "--word-regexp": "flag",
      });
      const rest = [...positional];
      const pattern = options["-e"] ?? rest.shift();
      if (pattern === undefined || pattern === "") throw usage("探す文字を指定してください");
      if (rest.length > 1) throw usage("時点は 1 つだけ挙げてください");
      const repo = await git.readable();
      if (!repo) throw new GitCliError("NOT_FOUND", "まだ記録がありません");
      const commit = await rev(repo, rest[0] ?? "HEAD");
      const found = await history.grep(repo, commit, String(pattern), {
        fixed: Boolean(options["-F"] || options["--fixed-strings"]),
        extended: Boolean(options["-E"] || options["--extended-regexp"]),
        ignoreCase: Boolean(options["-i"] || options["--ignore-case"]),
        word: Boolean(options["-w"] || options["--word-regexp"]),
      });
      const label = rest[0] ? `${rest[0]}:` : "";
      return {
        json: found.map((item) => ({ ...item, commit })),
        text: found.map((item) => `${label}${item.path}:${item.line}:${item.text}`).join("\n"),
      };
    },

    async status(argv) {
      parseGitArgs(argv, { "-s": "flag", "--short": "flag" });
      const repo = await git.current();
      if (!repo) return { json: { recorded: false }, text: "まだ記録がありません" };
      const head = await history.headCommit(repo);
      const tree = await history.worktreeTree(repo);
      const diff = head
        ? await history.diffNodes(repo, head, tree)
        : { nodes: [], files: [], counts: {} };
      const pending = await history.readPending(repo);
      const clean = !diff.nodes.length && !diff.files.length;
      const waiting = pending
        ? [
            `記録を待っている変更: ${pending.actor}（${ORIGIN_LABEL[pending.origin] ?? pending.origin}）` +
              ` ${pending.ops} 回・${relativeTime(pending.first)}から・最後は${relativeTime(pending.last)}`,
            "  （切れ目で 1 件の記録になる。いま記録するには tm git commit -m <見出し>）",
          ]
        : [];
      return {
        json: { head, clean, pending, ...diff },
        text: clean
          ? `記録はいまのファイルと同じです（${head?.slice(0, 7) ?? "-"}）`
          : [...waiting, "まだ記録していない変更:", ...nodeLines(diff)].join("\n"),
      };
    },

    async commit(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "-m": "value",
        "--message": "value",
        "-a": "flag",
        "--all": "flag",
      });
      if (positional.length) throw usage("tm git commit [-m <見出し>]（ファイルは挙げられません）");
      const subject = options["-m"] ?? options["--message"] ?? git.source.reason;
      const { recorded } = await git.record({ cut: true, subject });
      if (!recorded)
        return {
          json: { recorded: null },
          text: "記録を待っている変更はありません（いまのファイルは記録と同じです）",
        };
      const repo = await git.current();
      const [info] = repo ? await history.log(repo, { limit: 1, range: recorded.hash }) : [];
      return {
        json: { recorded, ...(info ?? {}) },
        text: `[main ${recorded.short}] ${info?.message ?? ""}\n  ${info?.nodes ?? 0} ノード`,
      };
    },

    async tag(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "-l": "flag",
        "--list": "flag",
        "-m": "value",
        "-a": "flag",
      });
      if (options["-l"] || options["--list"] || positional.length === 0) {
        const repo = await git.readable();
        const tags = repo ? await history.listTags(repo) : [];
        return {
          json: tags,
          text: tags
            .map((tag) =>
              [tag.name, tag.commit.slice(0, 7), tag.message !== tag.name ? tag.message : ""]
                .filter(Boolean)
                .join("  ")
            )
            .join("\n"),
        };
      }
      if (positional.length > 2) throw usage("tag <名前> [<時点>]");
      // 名前を付ける時点が、いまの姿になるよう、待っている変更を先に記録する。
      if (positional[1] === undefined) await git.record({ cut: true });
      const repo = await git.readable();
      if (!repo) throw new GitCliError("NOT_FOUND", "まだ記録がありません");
      const commit = await rev(repo, positional[1] ?? "HEAD");
      try {
        const created = await history.addTag(repo, positional[0], commit, {
          actor: git.source.actor,
          message: options["-m"] ?? git.source.reason,
        });
        return {
          json: created,
          text: `名前を付けました: ${created.name} → ${commit.slice(0, 7)}`,
        };
      } catch (error) {
        throw new GitCliError(error.code ?? "ERROR", error.message);
      }
    },

    async restore(argv) {
      const { options, positional, paths } = parseGitArgs(argv, {
        "--source": "value",
        "-s": "value",
        "--under": "value",
        "--dry-run": "flag",
        "-n": "flag",
        "--worktree": "flag",
        "-W": "flag",
      });
      const source = options["--source"] ?? options["-s"];
      if (!source)
        throw usage("--source=<時点> を指定してください（例: tm git restore --source=HEAD~3）");
      const nodes = await Promise.all([...positional, ...paths].map(nodeId));
      return change("restore", {
        rev: source,
        nodes,
        ...(options["--under"] ? { under: await nodeId(options["--under"]) } : {}),
        dryRun: Boolean(options["--dry-run"] || options["-n"]),
      });
    },

    async revert(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "--dry-run": "flag",
        "-n": "flag",
        "--no-edit": "flag",
        "--under": "value",
      });
      if (positional.length !== 1) throw usage("取り消す記録を 1 つ挙げてください");
      return change("revert", {
        rev: positional[0],
        ...(options["--under"] ? { under: await nodeId(options["--under"]) } : {}),
        dryRun: Boolean(options["--dry-run"] || options["-n"]),
      });
    },
  };

  /** 戻す・取り消す。アプリが起動していればアプリに頼む。 */
  async function change(kind, request) {
    const result = await git.change(kind, request);
    const verb = kind === "revert" ? "取り消" : "戻";
    const changes = result.changes ?? [];
    const lines = changes.map(
      (entry) =>
        `  ${{ added: "+", removed: "-", changed: "~" }[entry.change]} ${entry.name}  ${entry.id}` +
        (entry.fields?.length ? `  （${entry.fields.join("・")}）` : "")
    );
    const within = result.scope ? `「${result.scope.name}」の配下で ` : "";
    const head = request.dryRun
      ? `${within}${verb}すと変わるもの（--dry-run。まだ${verb}していません）: ${changes.length} 件`
      : result.changed
        ? `${within}${verb}しました（${result.mode === "app" ? "アプリで" : "ワークスペースで"}）: ${changes.length} 件` +
          (result.recorded ? `  記録 ${result.recorded.short}` : "")
        : `変わるノードはありません`;
    const notes = [];
    if (result.conflicts?.length)
      notes.push(
        "その後に変わっていて取り消せないノード:",
        ...result.conflicts.map((entry) => `  ! ${entry.name}  ${entry.id}`)
      );
    if (result.outside?.length)
      notes.push(
        "配下の外にも影響（親のつながりが変わる）:",
        ...result.outside.map(
          (entry) =>
            `  > ${entry.name}  ${entry.id}` +
            (entry.leaves.length
              ? `  「${entry.leaves.map((item) => item.name).join("」「")}」から外れる`
              : "") +
            (entry.joins.length
              ? `  「${entry.joins.map((item) => item.name).join("」「")}」に入る`
              : "")
        )
      );
    if (result.problems?.length) notes.push(...result.problems.map((text) => `  ! ${text}`));
    if (!request.dryRun && result.changed)
      notes.push(
        kind === "revert"
          ? "アプリの「元に戻す」（Ctrl+Z）か、tm git restore --source=HEAD~1 で取り消す前に戻せます"
          : "アプリの「元に戻す」（Ctrl+Z）か、tm git restore --source=HEAD~1 で戻す前に戻せます"
      );
    const { graph: _graph, delta: _delta, ...json } = result;
    return { json, text: [head, ...lines, ...notes].join("\n") };
  }

  return async (argv) => {
    const [name, ...rest] = argv;
    if (!name || name === "help" || name === "--help" || name === "-h")
      return { json: { help: GIT_HELP }, text: GIT_HELP };
    if (!Object.hasOwn(commands, name))
      throw usage(
        `使えないサブコマンドです: ${name}（log・tree・show・diff・grep・status・commit・tag・restore・revert）`
      );
    return commands[name](rest);
  };
}

/** 空の tree（最初の記録と比べるとき）。 */
async function emptyTree(repo) {
  const { stdout } = await runGit(repo, ["hash-object", "-t", "tree", "--stdin"], { input: "" });
  return stdout.trim();
}

/** ノードごとの違いを行にする。 */
function nodeLines(diff) {
  const mark = { added: "+", removed: "-", changed: "~" };
  const { added = 0, removed = 0, changed = 0 } = diff.counts ?? {};
  return [
    `  増えた ${added} / 消えた ${removed} / 変わった ${changed}`,
    ...diff.nodes.map(
      (node) =>
        `  ${mark[node.change]} ${node.name || "(名前なし)"}  ${node.id}` +
        (node.fields.length ? `  （${node.fields.join("・")}）` : "") +
        (node.files.length ? `  ファイル ${node.files.length}` : "")
    ),
    ...diff.files.map((file) => `  ${mark[file.change]} ${file.path}`),
  ];
}

/**
 * `tm git` のオプションのうち、tm 全体のもの（--ws・--json など）を取り出す。
 * 残りは git の書き方としてそのまま読む。`--` の後ろは取り出さない。
 * @param {string[]} argv
 */
function splitGlobalOptions(argv) {
  const VALUE = new Set(["--ws", "--encoding", "--actor", "--reason"]);
  const FLAG = new Set(["--json", "--pretty", "--ndjson"]);
  /** @type {Record<string, any>} */
  const options = {};
  const rest = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    const eq = arg.indexOf("=");
    const key = eq === -1 ? arg : arg.slice(0, eq);
    if (VALUE.has(key)) {
      const value = eq === -1 ? argv[(index += 1)] : arg.slice(eq + 1);
      if (value === undefined) throw usage(`${key} に値がありません`);
      options[key.slice(2)] = value;
    } else if (FLAG.has(arg)) options[arg.slice(2)] = true;
    else rest.push(arg);
  }
  return { options, rest };
}

module.exports = {
  createGitCommand,
  parseGitArgs,
  splitGlobalOptions,
  GitCliError,
  GIT_HELP,
  localTime,
  relativeTime,
  historyRootOf: (dataDirectory) => path.join(dataDirectory, "history"),
};
