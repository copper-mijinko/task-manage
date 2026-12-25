const { app, BrowserWindow, screen } = require("electron");
const { usePortableDataDirectory, resolveAppDataPath } = require("./app-paths");
// ポータブル版（実行ファイルの隣に data フォルダがある）か TASK_MANAGE_DATA_DIR
// の指定があれば、利用者データ領域をそこへ移す。ログや localStorage の置き場所
// も決まるので、ほかのモジュールを読み込む前に行う。
const portableDataDirectory = usePortableDataDirectory(app);
const path = require("path");
const { performance } = require("perf_hooks");
const log = require("electron-log/main");
const { startCrashLog } = require("./crash-log");
const workspaceGraph = require("../core/workspace-graph");
const { setIndexRoot } = require("../core/store/file-index");
const { startEarlyWorkspaceRead } = require("./early-read");

// Electron が起動しきる（ready）のを待たずに、開いているワークスペースを読み始める。
// 残りのモジュールの読み込み・ウィンドウの作成・画面の読み込みと並行して進む。
startCrashLog();
workspaceGraph.setWarningHandler((message) => log.warn(message));
// 変更の記録（内部の git リポジトリ。`docs/history.md`）は、アプリのデータの置き場所に置く。
// ワークスペースのフォルダーには置かない（利用者の .git と混ざらないように）。
workspaceGraph.setHistoryRoot(path.join(path.dirname(resolveAppDataPath("meta.json")), "history"), {
  assetsLater: true,
});
// 索引（読み込みと検索を速くする。`docs/performance.md`）も同じ。OneDrive などに置かない。
setIndexRoot(path.join(path.dirname(resolveAppDataPath("meta.json")), "index"), {
  onWarn: (message) => log.warn(message),
});
startEarlyWorkspaceRead({
  metaPath: resolveAppDataPath("meta.json"),
  read: (workspacePath) => workspaceGraph.readWorkspaceGraph(workspacePath),
  onError: (err) => log.warn("Could not read the active workspace early:", err.message),
});
const { createSettingsStore } = require("../core/settings-store");
const { createIpcRegistrar, broadcast } = require("./ipc-registrar");
const { loadWindowState, trackWindowState } = require("./window-state");
const { configureAgentDebugging } = require("./agent-debug");
const { performanceMetrics } = require("./performance-metrics");
const { createIpcSenderValidator, createWorkspaceAuthorizer } = require("./ipc-security");
const {
  attachZoomControls,
  attachTextContextMenu,
  denyRendererNavigation,
  forwardWindowState,
  registerWindowControlIpc,
} = require("./window-controls");
const { registerSettingsIpc } = require("./ipc/settings-ipc");
const { registerExternalIpc } = require("./ipc/external-ipc");
const { registerFindInPageIpc, forwardFindInPageResults } = require("./ipc/find-in-page-ipc");
const { registerWorkspaceIpc } = require("./ipc/workspace-ipc");
const { registerTaskDetailWindows } = require("./task-detail-window");

// 同じ設定の置き場所で 2 つ目のアプリは起動しない（同じワークスペースを 2 つのアプリが
// 書くと、履歴と内容がずれる）。2 つ目を起動しようとしたら、1 つ目のウィンドウを前に出す。
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();
/** 画面の読み込みが終わらなくても、CLI の通り道はこの時間で開く。 */
const CLI_BRIDGE_DELAY_MS = 5000;
/** 2 つ目の起動のときに前に出すウィンドウ。ready のあとで決まる。 */
let focusMainWindow = () => {};
app.on("second-instance", () => focusMainWindow());

const agentDebugging = configureAgentDebugging(app);
if (portableDataDirectory) {
  log.info(`Storing user data in ${portableDataDirectory}`);
}
if (agentDebugging) {
  log.info(`Agent UI debugging enabled at http://${agentDebugging.host}:${agentDebugging.port}`);
}

function shouldOpenDevTools() {
  const testLikeEnvironment =
    process.env.NODE_ENV === "test" ||
    process.env.PLAYWRIGHT_TEST === "true" ||
    process.env.TASK_MANAGE_OPEN_DEVTOOLS === "false";
  return !app.isPackaged && !testLikeEnvironment;
}

function createMainWindow() {
  // 前回終了時の大きさ・位置を復元する。ウィンドウを作る前に要るので、
  // 専用の小さな状態ファイルだけを同期で読む。
  const windowStateFile = resolveAppDataPath("window-state.json");
  const windowState = loadWindowState(windowStateFile, screen.getAllDisplays());
  const win = new BrowserWindow({
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      zoomFactor: 1.0,
      ...(agentDebugging ? { backgroundThrottling: false } : {}),
    },
    width: windowState.width,
    height: windowState.height,
    ...(windowState.x !== undefined && windowState.y !== undefined
      ? { x: windowState.x, y: windowState.y }
      : {}),
    minWidth: windowState.minWidth,
    minHeight: windowState.minHeight,
    frame: false,
    titleBarStyle: "hidden",
  });
  if (windowState.isMaximized) win.maximize();
  trackWindowState(win, windowStateFile);

  win.webContents.once("dom-ready", () => {
    performanceMetrics.record("startup.processToDomReady", performance.now());
  });
  win.webContents.once("did-finish-load", () => {
    performanceMetrics.record("startup.processToLoadFinished", performance.now());
  });
  attachZoomControls(win);
  attachTextContextMenu(win);
  denyRendererNavigation(win);
  forwardWindowState(win);
  forwardFindInPageResults(win.webContents);
  return win;
}

app.on("ready", () => {
  if (!hasInstanceLock) return;
  const appReadyAt = performance.now();
  performanceMetrics.record("startup.processToAppReady", appReadyAt);

  let mainWindow = createMainWindow();
  performanceMetrics.record("startup.appReadyToBrowserWindow", performance.now() - appReadyAt);

  const settings = createSettingsStore({
    filePath: resolveAppDataPath("meta.json"),
    defaults: { theme: "dark" },
    onError: (err) => {
      log.error("Failed to write settings:", err.message);
      broadcast("save-error", `Failed to save data: ${err.message}`);
    },
  });

  /** @returns {string[]} */
  const knownWorkspacePaths = () => {
    const workspaces = /** @type {{ path: string }[]} */ (settings.get("workspaces") || []);
    const active = /** @type {string | undefined} */ (settings.get("activeWorkspace"));
    return [...workspaces.map((item) => item.path), active].filter(Boolean);
  };
  const workspaceAuthorizer = createWorkspaceAuthorizer({ getWorkspacePaths: knownWorkspacePaths });
  const ipc = createIpcRegistrar(
    createIpcSenderValidator({
      rendererDirectory: path.join(__dirname, "../renderer"),
      devOrigins: process.env.VITE_DEV === "true" ? ["http://localhost:5173"] : [],
    })
  );

  registerSettingsIpc(ipc, settings);
  registerExternalIpc(ipc, workspaceAuthorizer);
  registerFindInPageIpc(ipc);
  registerWindowControlIpc(ipc);
  const workspaceApplication = registerWorkspaceIpc(ipc, {
    settings,
    workspaceAuthorizer,
    knownWorkspacePaths,
  });
  // CLI（tm）の書く操作を受け取る。アプリが起動しているあいだは、CLI はファイルへ
  // 直接書かずにここへ渡す（docs/cli.md）。起動の速さに響かないよう、画面を
  // 読み終えてから（遅くとも数秒後に）開く。
  /** @type {{ close: () => void } | null} */
  let cliBridge = null;
  let cliBridgeStarted = false;
  const openCliBridge = () => {
    if (cliBridgeStarted) return;
    cliBridgeStarted = true;
    const { startCliBridge } = require("./cli-bridge");
    void startCliBridge({
      dataDirectory: path.dirname(resolveAppDataPath("meta.json")),
      application: workspaceApplication,
    }).then((bridge) => (cliBridge = bridge));
  };
  mainWindow.webContents.once("did-finish-load", openCliBridge);
  setTimeout(openCliBridge, CLI_BRIDGE_DELAY_MS).unref();
  app.on("will-quit", () => cliBridge?.close());
  focusMainWindow = () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };

  const detailWindows = registerTaskDetailWindows(ipc, {
    getMainWindow: () => mainWindow,
    readGraph: (workspacePath) => workspaceApplication.read(workspacePath),
  });

  if (process.env.VITE_DEV === "true") {
    mainWindow.loadURL("http://localhost:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
  if (shouldOpenDevTools()) mainWindow.webContents.openDevTools();

  mainWindow.on("closed", () => {
    mainWindow = null;
    detailWindows.closeAll();
  });

  // グラフの保存は操作ごとに一時ファイルへ書いてから置き換えるので、途中で
  // 落ちても壊れない。それでも書きかけの操作は失いたくないので、終了前に
  // 待ち行列が空くのを待つ。
  let quitting = false;
  app.on("before-quit", (event) => {
    settings.flush();
    if (performanceMetrics.enabled) {
      log.info(`[perf-summary] ${JSON.stringify(performanceMetrics.summary())}`);
    }
    if (quitting || !workspaceGraph.hasPendingWrites()) return;
    event.preventDefault();
    quitting = true;
    workspaceGraph
      .whenIdle({ record: true })
      .catch((err) => log.error("workspace graph flush error:", err.message))
      .finally(() => app.quit());
  });
});
