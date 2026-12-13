/**
 * `tm git` — 変更の記録（内部の git リポジトリ。`docs/history.md`）を、git と同じ
 * 書き方で読む・戻す。
 *
 * git をそのまま呼べるようにはしない。使えるのは下の決まったサブコマンドとオプション
 * だけで、値は 1 つの引数（`--since=…` の形など）として git に渡す。時点の指定は
 * 形を確かめてからハッシュにし、ノードの指定はパスに直してから渡す。
 *
 * - 読む: log・tree・show・diff・grep・status・tag（一覧）
 * - 書く: tag（名前を付ける）・restore・revert
 *
 * 読む前に、まだ記録していない変更を記録する（いまのファイルと記録をそろえる）。
 * `status` と、時点を挙げない `diff` は、記録していない変更そのものを見るので、そろえない。
 */
const path = require("path");
const history = require("../core/history/repo");
const { runGit } = require("../core/history/git");

const VERSION_NOTE = "tm git は、git と同じ書き方の一部だけを受け付けます（tm git help）";

const GIT_HELP = `tm git — 変更の記録を git と同じ書き方で読む・戻す

ワークスペースの変更は、アプリのデータの置き場所の内部の git リポジトリに 1 件ずつ記録
される（画面の操作は数秒ごとにまとめて、CLI の操作は 1 回ごとに、外での変更は開いたときに）。
利用者のワークスペースの .git には触れない。記録は消さない（戻すのも 1 件の記録として足す）。

  tm git log [<時点>] [-n <数>] [--oneline] [--since=<日時>] [--until=<日時>]
             [--author=<名前>] [--grep=<文字>] [-S<文字>] [-G<正規表現>] [-- <ノード>...]
  tm git tree [-n <数>] [--since=…] [--author=…] [-- <ノード>...]
                         記録の流れを、見出し・誰が・どこから・何件で 1 行ずつ。
                         ↩ は戻した記録（どの時点へ）、⊘ は取り消した記録
  tm git show [<時点>] [--stat] [-p]      記録 1 件（変わったノードの一覧。-p で本文の差分）
  tm git show <時点>:<ノード>             その時点のノードのファイル（Markdown）
  tm git diff [<時点> [<時点>]] [--stat | --name-status | --nodes] [-U<n>] [--word-diff]
             [-- <ノード>...]
                         時点を挙げなければ、まだ記録していない変更。1 つなら、その時点と
                         いま。--nodes はノードごと（増えた・消えた・変わった欄）
  tm git grep [-F] [-E] [-i] [-w] [-e] <文字> [<時点>]   その時点の Markdown の中を探す
  tm git status                            まだ記録していない変更
  tm git tag [-l]                          名前を付けた時点の一覧
  tm git tag <名前> [<時点>] [-m <説明>]   時点に名前を付ける（大きな整理の前に）
  tm git restore --source=<時点> [--dry-run] [-- <ノード>...]
                         その時点の姿に戻す（ノードを挙げれば、そのノードだけ）。戻すのも
                         1 件の記録になり、アプリの「元に戻す」（Ctrl+Z）の 1 段にもなる。
                         戻したのを戻すには、戻す前の時点（tm git tree の 1 つ下）へ restore
  tm git revert <時点> [--dry-run]
                         その記録の変更だけを取り消す。その後に同じノードが変わっていれば断る

時点: ハッシュ（4 桁以上）・HEAD・latest・タグの名前、後ろに ~<n>（n 件前）・^ を付けられる。
      @{<日時>}（その日時の時点。例 @{2026-12-01 09:00}・@{yesterday}）
ノード: id・名前・経路（tm の指定と同じ）。いまは無いノードは id で指す
出力: 既定は git と同じ形の文字。--json で JSON。--actor・--reason は書く操作の記録に残す
使えないもの: commit・checkout・reset・branch・merge・rebase・stash・clean・config・gc・
      push・pull など（記録は一本道で、消す操作はない）`;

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
  function nodeId(text) {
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
      const id = nodeId(text);
      let found = await history.nodePathspecs(repo, ["HEAD", ...revs], id);
      if (!found.length) {
        const { stdout } = await runGit(repo, [
          "log",
          "--format=%H",
          `-Sid: ${id}`,
          history.BRANCH,
          "--",
        ]);
        const commits = stdout.split("\n").filter(Boolean).slice(0, 5);
        const parents = [];
        for (const commit of commits) {
          const parent = await history.parentOf(repo, commit);
          if (parent) parents.push(parent);
        }
        found = await history.nodePathspecs(repo, [...commits, ...parents], id);
      }
      if (!found.length) throw new GitCliError("NOT_FOUND", `記録にないノードです: ${text}`);
      specs.push(...found);
    }
    return [...new Set(specs)];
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
        const id = nodeId(target.slice(colon + 1));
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
      const [info] = await history.log(repo, { limit: 1, range: commit });
      const parent = await history.parentOf(repo, commit);
      const base = parent ?? (await emptyTree(repo));
      const diff = await history.diffNodes(repo, base, commit);
      const head = await headOf(repo);
      const header = [
        `commit ${info.hash}${decoration(info, head)}`,
        `Author: ${info.author} <${info.origin ?? "?"}@task-manage>`,
        `Date:   ${localTime(info.at)}`,
        "",
        `    ${marker(info)}${info.message}`,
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
        const ids = new Set(paths.map(nodeId));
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
      const clean = !diff.nodes.length && !diff.files.length;
      return {
        json: { head, clean, ...diff },
        text: clean
          ? `記録はいまのファイルと同じです（${head?.slice(0, 7) ?? "-"}）`
          : ["まだ記録していない変更:", ...nodeLines(diff)].join("\n"),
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
        "--dry-run": "flag",
        "-n": "flag",
        "--worktree": "flag",
        "-W": "flag",
      });
      const source = options["--source"] ?? options["-s"];
      if (!source)
        throw usage("--source=<時点> を指定してください（例: tm git restore --source=HEAD~3）");
      const nodes = [...positional, ...paths].map(nodeId);
      return change("restore", {
        rev: source,
        nodes,
        dryRun: Boolean(options["--dry-run"] || options["-n"]),
      });
    },

    async revert(argv) {
      const { options, positional } = parseGitArgs(argv, {
        "--dry-run": "flag",
        "-n": "flag",
        "--no-edit": "flag",
      });
      if (positional.length !== 1) throw usage("取り消す記録を 1 つ挙げてください");
      return change("revert", {
        rev: positional[0],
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
    const head = request.dryRun
      ? `${verb}すと変わるもの（--dry-run。まだ${verb}していません）: ${changes.length} 件`
      : result.changed
        ? `${verb}しました（${result.mode === "app" ? "アプリで" : "ワークスペースで"}）: ${changes.length} 件` +
          (result.recorded ? `  記録 ${result.recorded.short}` : "")
        : `変わるノードはありません`;
    const notes = [];
    if (result.conflicts?.length)
      notes.push(
        "その後に変わっていて取り消せないノード:",
        ...result.conflicts.map((entry) => `  ! ${entry.name}  ${entry.id}`)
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
        `使えないサブコマンドです: ${name}（log・tree・show・diff・grep・status・tag・restore・revert）`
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
