#!/usr/bin/env node
/**
 * task-manage の CLI（`tm`）。人や生成 AI が、ファイルを直接書き換えずにワークスペースを
 * 読む・整理するための入口。
 *
 * - 開発中: `node cli/tm.js <command> ...`
 * - 配布版: `task-manage.exe --cli <command> ...`（Windows は同梱の `tm.cmd`）
 *
 * 出力は既定で JSON（1 つの値）。`--ndjson` で 1 行 1 件、`--pretty` で人が読む形。
 * 使い方は `docs/cli.md`。
 */
const fs = require("fs");
const path = require("path");
const { appDataDirectory } = require("../core/paths");
const { loadWorkspace } = require("../core/store/loader");
const { readBody, absoluteDir } = require("../core/store/body");
const query = require("../core/query");
const { applyOps, WriteError } = require("./write");
const { readRecentSteps } = require("../core/store/history");

const EXIT = { OK: 0, ERROR: 1, USAGE: 2, NOT_FOUND: 3, AMBIGUOUS: 4, CONFLICT: 5 };

class CliError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const HELP = `使い方: tm <command> [引数] [オプション]

読む:
  info                         ワークスペースの概要（場所・件数・Inbox・ナレッジ）
  find [語...]                 探す（名前・タグ・本文。--name --tag --status --in --depth
                               --archived --sort name|created|due --limit --fields）
  show <ノード>                1 件の要約（--body で本文も）
  children <ノード>            子の一覧
  parents <ノード>             親の一覧
  tree [<ノード>]              階層（--depth 既定 3）
  path <ノード>                ルートからの名前の経路
  attachments <ノード>         添付の一覧（名前・大きさ・絶対パス）
  log                          最近の変更（誰が・なぜ。--limit 既定 20）

書く（1 回の実行が 1 回の「元に戻す」になる）:
  add <名前> [--to <親>]       足す（既定は Inbox。--status --start --due --tag --body --body-file）
  move <ノード> --to <親>      移す（親が複数なら --from で移動元）
  link <ノード> --to <親>      ほかの親の下にも置く（多親）
  unlink <ノード> --from <親>  その親の下から外す（親が 1 つのときは外せない）
  order <ノード> [--in <親>]   並び順を変える（--before <兄弟> / --after <兄弟> / --first / --last）
  tag <ノード> +<タグ> -<タグ> タグを足す・外す
  done <ノード>...             完了にする
  set <ノード> [--name --status --start --due --tags --body --body-file]
                               項目を変える（none で外す）
  archive <ノード> [--from <親>]
                               アーカイブ（--from でその親の下だけ）
  restore <ノード> [--from <親>]
                               アーカイブから戻す（--from でその親の下だけのアーカイブを戻す）
  apply <ファイル | ->         操作の列（JSON）をまとめて実行する
  add・move・link の並び順: --before <兄弟> / --after <兄弟> / --first / --last（既定は末尾）
  書くときの共通: --dry-run（書かずに結果だけ） --reason <理由> --actor <名前>

ノードの指し方: id（推奨）・root・inbox・knowledge・名前・「親/子」の経路
共通: --ws <フォルダー>（既定は TM_WORKSPACE、なければアプリで開いているワークスペース）
      --ndjson  --pretty  --help
アプリが起動していれば、書く操作はアプリに渡す（画面にすぐ出て、アプリで元に戻せる）
終了コード: 0 成功 / 1 失敗 / 2 使い方の誤り / 3 見つからない / 4 候補が複数 / 5 競合`;

/** `--key value`・`--key=value`・`--flag` を読む。値を取らない名前は `flags`。 */
function parseArgs(argv, flags) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq === -1 ? undefined : eq);
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else if (flags.has(key)) value = true;
    else {
      value = argv[index + 1];
      if (value === undefined) throw new CliError("USAGE", `--${key} に値がありません`);
      index += 1;
    }
    if (key in options) options[key] = [].concat(options[key], value);
    else options[key] = value;
  }
  return { positional, options };
}

const FLAGS = new Set(["ndjson", "pretty", "help", "archived", "dry-run", "first", "last"]);
/** `show --body` は値を取らない（ほかのコマンドの `--body` は本文の値）。 */
const COMMAND_FLAGS = { show: ["body"] };
const list = (value) =>
  value === undefined
    ? []
    : []
        .concat(value)
        .flatMap((item) => String(item).split(","))
        .map((item) => item.trim())
        .filter(Boolean);
const integer = (value, name) => {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0)
    throw new CliError("USAGE", `--${name} には 0 以上の整数を指定してください`);
  return number;
};

/** 登録済みのワークスペースの一覧と、開いているもの（アプリの `meta.json`）。 */
function readAppSettings(env, runtime) {
  const { directory } = appDataDirectory({ env, ...runtime });
  try {
    const data = JSON.parse(fs.readFileSync(path.join(directory, "meta.json"), "utf8"));
    return {
      directory,
      workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
      active: data.activeWorkspace ?? null,
    };
  } catch {
    return { directory, workspaces: [], active: null };
  }
}

/**
 * 対象のワークスペースを決める。`--ws` は登録名（label）かフォルダー。
 * アプリに登録されたワークスペースだけを扱う（思わぬフォルダーを読まないため）。
 */
function resolveWorkspace(options, env, runtime) {
  const settings = readAppSettings(env, runtime);
  const wanted = options.ws ?? env.TM_WORKSPACE ?? settings.active;
  if (!wanted)
    throw new CliError(
      "USAGE",
      "ワークスペースが決まりません。--ws で指定するか、アプリでワークスペースを開いてください"
    );
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const byLabel = settings.workspaces.find((item) => item.label && item.label === wanted);
  const registered = byLabel ?? settings.workspaces.find((item) => same(item.path, wanted));
  if (!registered && !(settings.active && same(settings.active, wanted)))
    throw new CliError("NOT_FOUND", `アプリに登録されていないワークスペースです: ${wanted}`, {
      registered: settings.workspaces.map((item) => ({
        label: item.label ?? null,
        path: item.path,
      })),
    });
  const workspacePath = path.resolve(registered?.path ?? wanted);
  if (!fs.existsSync(path.join(workspacePath, "_workspace.md")))
    throw new CliError("NOT_FOUND", `ワークスペースのフォルダーが見つかりません: ${workspacePath}`);
  return {
    path: workspacePath,
    label: registered?.label ?? null,
    dataDirectory: settings.directory,
  };
}

/** 本文を文字列にする（Quill の形式は文字だけを取り出す）。 */
function bodyText(body) {
  if (typeof body === "string") return body;
  if (body && Array.isArray(body.ops))
    return body.ops.map((op) => (typeof op.insert === "string" ? op.insert : "")).join("");
  return "";
}

async function openContext(options, env, runtime) {
  const workspace = resolveWorkspace(options, env, runtime);
  // 読むだけ。アプリの読み込み（openWorkspace）と違い、修復を書き戻さない。
  const loaded = await loadWorkspace(workspace.path, { lazy: true });
  const { graph, locations } = loaded;
  const relFile = (id) => {
    const location = locations.get(id);
    return location ? [location.dir, location.file].filter(Boolean).join("/") : undefined;
  };
  const bodyOf = async (id) => {
    const node = graph.nodes[id];
    const location = locations.get(id);
    if (!location) return "";
    if (node.bodyLoaded !== false) return bodyText(node.body);
    return bodyText((await readBody(workspace.path, node, location)).body);
  };
  const ref = (text) => {
    try {
      return query.resolveRef(graph, text);
    } catch (error) {
      if (error instanceof query.QueryError)
        throw new CliError(error.code, error.message, error.detail);
      throw error;
    }
  };
  /** 添付の一覧。`path` は絶対パス（ノードのフォルダーの外を指すものは出さない）。 */
  const attachmentsOf = (id) => {
    const location = locations.get(id);
    if (!location || location.memo) return [];
    const dir = absoluteDir(workspace.path, location);
    return (graph.nodes[id].attachments ?? [])
      .map((item) => {
        const file = path.resolve(dir, item.relativePath ?? "");
        if (!file.startsWith(dir + path.sep)) return null;
        return {
          name: item.name,
          size: item.size ?? null,
          modified: item.modifiedAt ?? null,
          relativePath: item.relativePath,
          path: file,
          exists: fs.existsSync(file),
        };
      })
      .filter(Boolean);
  };
  return { workspace, graph, loaded, relFile, bodyOf, ref, env, attachmentsOf };
}

/** 書く操作の共通（`--dry-run`・`--reason`・`--actor`）。 */
async function write(ctx, options, ops) {
  const actor = options.actor ?? ctx.env.TM_ACTOR;
  return applyOps(ctx, ops, {
    dryRun: Boolean(options["dry-run"]),
    actor: actor === undefined ? undefined : String(actor),
    reason: options.reason === undefined ? undefined : String(options.reason),
    dataDirectory: ctx.workspace.dataDirectory,
  });
}

/** `--body`・`--body-file`（`-` で標準入力）。 */
function bodyOption(options, io) {
  if (options["body-file"] !== undefined) {
    const file = String(options["body-file"]);
    return file === "-" ? io.readStdin() : fs.readFileSync(path.resolve(file), "utf8");
  }
  return options.body === undefined ? undefined : String(options.body);
}

/** `add`・`set` の項目のオプション。 */
function fieldOptions(options, io) {
  /** @type {Record<string, any>} */
  const fields = {};
  for (const key of ["name", "status", "start", "due"])
    if (options[key] !== undefined) fields[key] = String([].concat(options[key]).at(-1));
  const tags = options.tags ?? options.tag;
  if (tags !== undefined) fields.tags = list(tags);
  const body = bodyOption(options, io);
  if (body !== undefined) fields.body = body;
  return fields;
}

/** `--before`・`--after`・`--first`・`--last`（並び順）。 */
function positionOptions(options) {
  /** @type {Record<string, any>} */
  const position = {};
  for (const key of ["before", "after"])
    if (options[key] !== undefined) position[key] = String([].concat(options[key]).at(-1));
  for (const key of ["first", "last"]) if (options[key]) position[key] = true;
  return position;
}

const single = (value, name) => {
  if (value === undefined) throw new CliError("USAGE", `--${name} を指定してください`);
  return String([].concat(value).at(-1));
};

/** `--fields a,b` で要約を絞る。 */
function pick(item, fields) {
  if (!fields.length) return item;
  return Object.fromEntries(
    fields.filter((field) => field in item).map((field) => [field, item[field]])
  );
}

const commands = {
  async info(_args, options, ctx) {
    const { graph, workspace, loaded } = ctx;
    const nodes = Object.values(graph.nodes);
    const named = (id) => (id && graph.nodes[id] ? { id, name: graph.nodes[id].name } : null);
    return {
      workspace: { path: workspace.path, label: workspace.label },
      root: named(graph.rootId),
      inbox: named(graph.inboxId),
      knowledge: named(graph.knowledgeId),
      nodes: nodes.length - 1,
      archived: nodes.filter((node) => node.archived).length,
      warnings: loaded.warnings ?? [],
    };
  },

  async find(args, options, ctx) {
    const { graph } = ctx;
    const text = args.join(" ");
    const filter = {
      text,
      name: options.name,
      tags: list(options.tag),
      status: list(options.status),
      in: options.in ? ctx.ref(options.in) : undefined,
      depth: integer(options.depth, "depth"),
      archived: Boolean(options.archived),
      sort: options.sort,
      limit: integer(options.limit, "limit") ?? 50,
    };
    if (filter.sort && !["name", "created", "due"].includes(filter.sort))
      throw new CliError("USAGE", "--sort は name・created・due のどれかです");
    let bodies;
    if (text.trim()) {
      // 本文まで探す。名前やタグで決まらないノードだけ、本文を読む。
      bodies = {};
      const candidates = query.findIds(graph, { ...filter, text: "", limit: undefined });
      for (const id of candidates) bodies[id] = await ctx.bodyOf(id);
    }
    const fields = list(options.fields);
    return query
      .findIds(graph, filter, bodies)
      .map((id) => pick(query.summarize(graph, id, { fileOf: ctx.relFile }), fields));
  },

  async show(args, options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    const item = {
      ...query.summarize(ctx.graph, id, { fileOf: ctx.relFile }),
      attachments: ctx.attachmentsOf(id),
    };
    return options.body ? { ...item, body: await ctx.bodyOf(id) } : item;
  },

  async children(args, options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    // 並び順（order）と、この親の下だけのアーカイブ（edgeArchived）も添える。
    return query
      .childrenOf(ctx.graph, id, { archived: Boolean(options.archived) })
      .map(({ node, link }) => ({
        ...query.summarize(ctx.graph, node.id, { fileOf: ctx.relFile }),
        order: link.order ?? 0,
        edgeArchived: Boolean(link.archived),
      }));
  },

  async parents(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return (ctx.graph.nodes[id].parents ?? [])
      .filter((parent) => ctx.graph.nodes[parent.id])
      .map((parent) => ({
        ...query.summarize(ctx.graph, parent.id, { fileOf: ctx.relFile }),
        order: parent.order ?? 0,
        edgeArchived: Boolean(parent.archived),
      }));
  },

  async attachments(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return ctx.attachmentsOf(id);
  },

  async tree(args, options, ctx) {
    const id = args.length ? ctx.ref(args[0]) : ctx.graph.rootId;
    return query.treeOf(ctx.graph, id, {
      depth: integer(options.depth, "depth") ?? 3,
      archived: Boolean(options.archived),
    });
  },

  async path(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return { id, path: query.namePath(ctx.graph, id) };
  },

  async log(_args, options, ctx) {
    const steps = await readRecentSteps(ctx.workspace.path, integer(options.limit, "limit") ?? 20);
    return steps.map((step) => ({
      seq: step.seq,
      at: step.meta?.at ?? null,
      origin: step.meta?.origin ?? null,
      actor: step.meta?.actor ?? null,
      reason: step.meta?.reason ?? null,
      nodes: step.nodes.length,
    }));
  },

  add(args, options, ctx) {
    const name = args.join(" ");
    if (!name.trim()) throw new CliError("USAGE", "名前を指定してください");
    /** @type {Record<string, any>} */
    const op = { op: "add", ...fieldOptions(options, ctx.io), ...positionOptions(options), name };
    if (options.to !== undefined) op.to = single(options.to, "to");
    return write(ctx, options, [op]);
  },

  move(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = {
      op: "move",
      node: required(args, "ノード"),
      to: single(options.to, "to"),
      ...positionOptions(options),
    };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  link(args, options, ctx) {
    return write(ctx, options, [
      {
        op: "link",
        node: required(args, "ノード"),
        to: single(options.to, "to"),
        ...positionOptions(options),
      },
    ]);
  },

  unlink(args, options, ctx) {
    return write(ctx, options, [
      { op: "unlink", node: required(args, "ノード"), from: single(options.from, "from") },
    ]);
  },

  tag(args, options, ctx) {
    const [node, ...changes] = args;
    required([node], "ノード");
    const add = [...changes.filter((item) => !item.startsWith("-")), ...list(options.add)]
      .map((item) => item.replace(/^\+/, ""))
      .filter(Boolean);
    const remove = [
      ...changes.filter((item) => item.startsWith("-")).map((item) => item.slice(1)),
      ...list(options.remove),
    ].filter(Boolean);
    if (!add.length && !remove.length)
      throw new CliError("USAGE", "足すタグ（+タグ）か外すタグ（-タグ）を指定してください");
    return write(ctx, options, [{ op: "tag", node, add, remove }]);
  },

  done(args, options, ctx) {
    required(args, "ノード");
    return write(
      ctx,
      options,
      args.map((node) => ({ op: "done", node }))
    );
  },

  set(args, options, ctx) {
    return write(ctx, options, [
      { op: "set", node: required(args, "ノード"), ...fieldOptions(options, ctx.io) },
    ]);
  },

  order(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "order", node: required(args, "ノード"), ...positionOptions(options) };
    if (options.in !== undefined) op.in = single(options.in, "in");
    return write(ctx, options, [op]);
  },

  restore(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "restore", node: required(args, "ノード") };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  archive(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "archive", node: required(args, "ノード") };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  apply(args, options, ctx) {
    const source = required(args, "操作の列のファイル（- で標準入力）");
    let data;
    try {
      const text =
        source === "-" ? ctx.io.readStdin() : fs.readFileSync(path.resolve(source), "utf8");
      data = JSON.parse(text);
    } catch (error) {
      throw new CliError("USAGE", `操作の列を読めませんでした: ${error.message}`);
    }
    const ops = Array.isArray(data) ? data : data?.ops;
    const merged = {
      ...options,
      reason: options.reason ?? (Array.isArray(data) ? undefined : data?.reason),
      actor: options.actor ?? (Array.isArray(data) ? undefined : data?.actor),
    };
    return write(ctx, merged, ops);
  },
};

function required(args, label) {
  if (!args[0]) throw new CliError("USAGE", `${label}を指定してください`);
  return args[0];
}

/** 人が読む形。一覧は 1 行 1 件、木は字下げ。 */
function pretty(value) {
  if (Array.isArray(value)) return value.map((item) => prettyLine(item)).join("\n");
  if (value && typeof value.mode === "string" && Array.isArray(value.results)) {
    const head = {
      "dry-run": "書かずに確かめました（--dry-run）",
      app: "アプリに渡して実行しました",
      direct: "ワークスペースに書きました",
    }[value.mode];
    const lines = value.results.map((item) => `  ${item.op}  ${item.name ?? ""}  ${item.id}`);
    return [head, ...lines, ...(value.undo ? [value.undo] : [])].join("\n");
  }
  if (value && Array.isArray(value.children) && "id" in value && !("path" in value)) {
    const lines = [];
    const walk = (node, depth) => {
      const mark = node.cycle ? " ↻" : node.more ? ` …(${node.more})` : "";
      const status = node.status ? ` [${node.status}]` : "";
      const archived = node.archived
        ? node.archived === "edge"
          ? " （この親の下ではアーカイブ）"
          : " （アーカイブ）"
        : "";
      lines.push(`${"  ".repeat(depth)}${node.name}${status}${archived}  ${node.id}${mark}`);
      node.children.forEach((child) => walk(child, depth + 1));
    };
    walk(value, 0);
    return lines.join("\n");
  }
  if (value && Array.isArray(value.path) && Object.keys(value).length === 2)
    return value.path.join(" / ");
  return Object.entries(value ?? {})
    .map(
      ([key, item]) =>
        `${key}: ${typeof item === "object" && item !== null ? JSON.stringify(item) : item}`
    )
    .join("\n");
}

function prettyLine(item) {
  if (!item || typeof item !== "object") return String(item);
  if ("seq" in item)
    return [item.at, item.actor ?? item.origin ?? "アプリ", item.reason, `${item.nodes} 件`]
      .filter(Boolean)
      .join("  ");
  const parts = [item.path ?? item.name, item.status ? `[${item.status}]` : "", item.id]
    .filter(Boolean)
    .join("  ");
  return parts;
}

/**
 * CLI を実行する。テストからも呼べるよう、入出力と終了コードを返す。
 *
 * @param {string[]} argv コマンド名からの引数
 * @param {{ env?: NodeJS.ProcessEnv, stdout?: (text: string) => void, stderr?: (text: string) => void,
 *   readStdin?: () => string, isPackaged?: boolean, execPath?: string }} [io]
 * @returns {Promise<number>} 終了コード
 */
async function run(argv, io = {}) {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((text) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text) => process.stderr.write(text));
  const runtime = { isPackaged: io.isPackaged, execPath: io.execPath };
  let format = "json";
  try {
    const [name, ...rest] = argv;
    const { positional, options } = parseArgs(
      rest,
      new Set([...FLAGS, ...(COMMAND_FLAGS[name] ?? [])])
    );
    if (options.ndjson) format = "ndjson";
    if (options.pretty) format = "pretty";
    if (!name || name === "help" || name === "--help" || options.help) {
      stdout(`${HELP}\n`);
      return name || options.help ? EXIT.OK : EXIT.USAGE;
    }
    const command = Object.hasOwn(commands, name) ? commands[name] : null;
    if (!command) throw new CliError("USAGE", `知らないコマンドです: ${name}（tm help で一覧）`);
    const ctx = await openContext(options, env, runtime);
    ctx.io = { readStdin: io.readStdin ?? (() => fs.readFileSync(0, "utf8")) };
    const result = await command(positional, options, ctx);
    if (format === "ndjson")
      stdout(
        []
          .concat(result)
          .map((item) => `${JSON.stringify(item)}\n`)
          .join("")
      );
    else if (format === "pretty") stdout(`${pretty(result)}\n`);
    else stdout(`${JSON.stringify(result, null, 2)}\n`);
    return EXIT.OK;
  } catch (error) {
    const code = error instanceof CliError || error instanceof WriteError ? error.code : "ERROR";
    const payload = { error: { code, message: error.message, ...(error.detail ?? {}) } };
    if (format === "pretty") {
      const candidates =
        payload.error.candidates?.map((item) => `  ${item.path}  ${item.id}`) ?? [];
      stderr(`${[error.message, ...candidates].join("\n")}\n`);
    } else stderr(`${JSON.stringify(payload)}\n`);
    return EXIT[code] ?? EXIT.ERROR;
  }
}

module.exports = { run, parseArgs, EXIT };

if (require.main === module) {
  run(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
