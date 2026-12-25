// 日々の流れ: クイック追加から Inbox を片付ける、見た目の設定が起動し直しても
// 残る、大きいワークスペースでも探して選んで直せる。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";
import {
  childrenOf,
  createWorkspace,
  graphOf,
  largeNodes,
  nodesNamed,
  row,
  rowMenu,
  run,
  select,
  columnSettings,
} from "./support.js";

const inboxBadge = (page) =>
  page.getByRole("button", { name: "Inboxを開く" }).locator(".InboxBtnBadge");

test("quick capture adds to the Inbox from anywhere, the badge counts it, and the Inbox view lists it", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await expect(inboxBadge(page)).toHaveText("1");

    // Enter は続けて追加、Shift+Enter は追加して閉じる。
    await page.keyboard.press("Control+n");
    const dialog = page.getByRole("dialog", { name: "Inboxへクイック追加" });
    const input = dialog.getByRole("textbox");
    await input.fill("Call Bob");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await input.fill("Buy milk");
    await input.press("Shift+Enter");
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(() => childrenOf(app, "inbox").sort())
      .toEqual(["Buy milk", "Call Bob", "Idea"]);
    await expect(inboxBadge(page)).toHaveText("3");

    await page.getByRole("button", { name: "Inboxを開く" }).click();
    const bob = Object.values(graphOf(app).nodes).find((n) => n.name === "Call Bob");
    await expect(row(page, `inbox/${bob.id}`)).toBeVisible();

    // 片付けると（アーカイブ）バッジが減る。
    await select(page, `inbox/${bob.id}`);
    await page.keyboard.press("Delete");
    await expect(inboxBadge(page)).toHaveText("2");
  });
});

test("density, row-number and column choices survive a restart", async () => {
  await run(createWorkspace(), async (app) => {
    let page = app.window;
    // 行番号は既定で出さない。設定で出すと、再起動後も出る。
    await expect(page.locator(".RowNumber")).toHaveCount(0);
    await page.getByRole("button", { name: "設定を開く", exact: true }).click();
    await page.getByRole("button", { name: "コンパクト", exact: true }).click();
    await page.getByRole("switch", { name: "一覧の行番号" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".RowNumber").first()).toHaveText("1");
    await columnSettings(page);
    const dialog = page.getByRole("dialog", { name: "列の設定" });
    await dialog.getByRole("checkbox", { name: "タグ", exact: true }).check();
    await dialog.getByRole("checkbox", { name: "開始日", exact: true }).uncheck();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: /タグ/ })).toBeVisible();

    await app.restart();
    page = app.window;
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.classList.contains("density-compact"))
      )
      .toBe(true);
    await expect(page.getByRole("columnheader", { name: /タグ/ })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /開始日/ })).toHaveCount(0);
    await expect(page.locator(".RowNumber").first()).toHaveText("1");
    await expect(row(page, "root/work/spec").getByRole("button", { name: /design/ })).toBeVisible();
  });
});

test("a large workspace renders a window of rows, and search, keyboard jumps and edits still reach far rows", async () => {
  await run(createWorkspace(largeNodes(2000)), async (app) => {
    const page = app.window;
    const rendered = await page.locator(".TableRow[data-row-path]").count();
    expect(rendered).toBeGreaterThan(10);
    expect(rendered).toBeLessThan(400);

    // 末尾へ飛ぶと、最後の行が描かれて操作対象になる。
    await select(page, "root/p0");
    await page.keyboard.press("End");
    await expect(row(page, "root/p19/p19-t98")).toBeVisible();
    await expect(row(page, "root/p19/p19-t98")).toHaveAttribute("tabindex", "0");

    // 遠くの行を検索で見つけて、そのまま状態を変える。
    await page.getByRole("textbox", { name: "ノード一覧を絞り込み" }).fill("Task 7-42");
    await expect(row(page, "root/p7/p7-t42")).toBeVisible();
    await expect(row(page, "root/p0/p0-t0")).toHaveCount(0);
    await select(page, "root/p7/p7-t42");
    await row(page, "root/p7/p7-t42")
      .getByRole("button", { name: "Task 7-42のステータス" })
      .click();
    await page.getByRole("option", { name: "完了", exact: true }).click();
    await expect.poll(() => graphOf(app).nodes["p7-t42"].status).toBe("Completed");

    // 絞り込みを外すと行は何百行も下へ動くが、選んでいる行は見える位置に戻る。
    await page.getByRole("textbox", { name: "ノード一覧を絞り込み" }).fill("");
    await expect(row(page, "root/p7/p7-t42")).toBeVisible();
    await expect(row(page, "root/p7/p7-t42")).toHaveAttribute("aria-selected", "true");
    await expect(row(page, "root/p0/p0-t0")).toHaveCount(0);
  });
});

test("an Inbox item moves into a project from the row menu, choosing the destination by search", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await rowMenu(page, "root/inbox/idea", "移動…");
    const dialog = page.getByRole("dialog", { name: "移動先を選ぶ" });
    // 自分自身・いまの親（Inbox）は候補に出ない。打つと候補が縮む。
    const options = dialog.getByRole("listbox", { name: "移動先の親の候補" }).getByRole("option");
    await expect(options.filter({ hasText: "Inbox" })).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "移動先の親" }).fill("wor");
    await expect(options.first().locator(".Name")).toHaveText("Work");
    await dialog.getByRole("textbox", { name: "移動先の親" }).press("Enter");
    await dialog.getByRole("button", { name: "移動", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => childrenOf(app, "work")).toContain("Idea");
    expect(childrenOf(app, "inbox")).toEqual([]);
    await expect(row(page, "root/work/idea")).toBeVisible();

    // 子孫は移動先に出ない（循環になるため）。
    await rowMenu(page, "root/work", "移動…");
    await dialog.getByRole("textbox", { name: "移動先の親" }).fill("spec");
    await expect(dialog.getByText("一致するノードがありません")).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test("adding a project starts naming it, and Esc cancels the new project", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const projects = () =>
      childrenOf(app, "root").filter((name) => !["Work", "Home", "Inbox"].includes(name));
    const addProject = async () => {
      const button = page.getByRole("button", { name: "プロジェクトを追加" });
      if (!(await button.isVisible()))
        await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
      await button.click();
    };

    // 作った直後の名前入力を Esc で取り消すと、プロジェクトも残らない。
    await addProject();
    const input = page.locator('.TableRow input[type="text"]:focus');
    await expect(input).toHaveValue("新しいプロジェクト");
    await page.keyboard.press("Escape");
    await expect.poll(projects).toEqual([]);

    // 名前を入れて Enter で確定すると、その名前で残り、フォーカスは行に戻る。
    await addProject();
    await expect(input).toBeVisible();
    await page.keyboard.type("Plan");
    await page.keyboard.press("Enter");
    await expect.poll(projects).toEqual(["Plan"]);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("role")))
      .toBe("row");
  });
});

/** 旧 Markdown 形式のプロジェクト（id と名前だけ持つルートと、ノード 1 つ）を置く。 */
function legacyProject(workspacePath, dir, { id, name, task }) {
  const projectDir = path.join(workspacePath, dir);
  fs.mkdirSync(path.join(projectDir, `${id}-task`), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, "_project.md"),
    `---\nid: ${id}\nname: ${name}\norder: 0\ncreated: 2026-01-01\n---\n`
  );
  fs.writeFileSync(
    path.join(projectDir, `${id}-task`, "_index.md"),
    `---\nid: ${id}-task\nname: ${task}\nparents:\n  - id: ${id}\n    order: 0\ncreated: 2026-01-02\n---\n${task} の本文\n`
  );
}

test("an old Markdown folder opens as it is, and edits go back into its files", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tm-legacy-"));
  const workspacePath = path.join(tempDir, "workspace");
  legacyProject(workspacePath, "old-alpha", {
    id: "old-a",
    name: "旧プロジェクトA",
    task: "旧タスク",
  });
  fs.writeFileSync(
    path.join(tempDir, "meta.json"),
    JSON.stringify({
      theme: "dark",
      workspaces: [{ label: "Legacy", path: workspacePath }],
      activeWorkspace: workspacePath,
    })
  );
  await run({ tempDir, workspacePath }, async (app) => {
    const page = app.window;
    // 取り込みの操作なしで、開いた直後から画面に出る。
    const rootId = graphOf(app).rootId;
    await expect(row(page, `${rootId}/old-a/old-a-task`)).toBeVisible();
    await select(page, `${rootId}/old-a/old-a-task`);
    await page.keyboard.press("F2");
    await page.locator('.TableRow input[type="text"]:focus').fill("旧タスク（直した）");
    await page.keyboard.press("Enter");
    // 旧形式のファイルのまま、そのノードのファイルだけが書き換わる。
    await expect
      .poll(() =>
        fs.readFileSync(path.join(workspacePath, "old-alpha", "old-a-task", "_index.md"), "utf8")
      )
      .toContain("name: 旧タスク（直した）");
    expect(fs.readFileSync(path.join(workspacePath, "old-alpha", "_project.md"), "utf8")).toContain(
      "name: 旧プロジェクトA"
    );
    // 元に戻すと、ファイルも戻る。
    await page.keyboard.press("Control+z");
    await expect
      .poll(() =>
        fs.readFileSync(path.join(workspacePath, "old-alpha", "old-a-task", "_index.md"), "utf8")
      )
      .toContain("name: 旧タスク\n");
  });
});

test("a project folder put in from outside appears after reloading from the disk", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    legacyProject(app.workspacePath, "added-later", {
      id: "later",
      name: "後から置いた",
      task: "後のタスク",
    });
    await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
    await page.getByRole("button", { name: /^ワークスペース: / }).click();
    await page.getByRole("menuitem", { name: "追加・管理…" }).click();
    await page.getByRole("button", { name: "ディスクから読み込み直す", exact: true }).click();
    await expect(page.getByText("ディスクの内容を読み込み直しました。")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(row(page, "root/later")).toBeVisible();
    await expect(row(page, "root/later/later-task")).toBeVisible();
    // 読み直したあとも、元に戻す履歴と編集はそのまま使える。
    await select(page, "root/later/later-task");
    await page.keyboard.press("F2");
    await page.locator('.TableRow input[type="text"]:focus').fill("後のタスク2");
    await page.keyboard.press("Enter");
    await expect.poll(() => nodesNamed(app, "後のタスク2").length).toBe(1);
  });
});

test("a node's file changed outside the app is not overwritten until the workspace is reloaded", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const file = path.join(app.workspacePath, "work", "spec", "_index.md");
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace("name: Spec", "name: Spec (by an assistant)")
    );
    await select(page, "root/work/spec");
    await page.keyboard.press("F2");
    await page.locator('.TableRow input[type="text"]:focus').fill("Spec v2");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/アプリの外で変更されています/)).toBeVisible();
    // 外での変更はそのまま残り、保存失敗にはならない。
    expect(fs.readFileSync(file, "utf8")).toContain("Spec (by an assistant)");
    await expect(page.getByRole("status").filter({ hasText: "保存失敗" })).toHaveCount(0);
  });
});

test("a project can be renamed from the sidebar menu", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const sidebar = page.getByRole("complementary", { name: "ナビゲーション" });
    const openMenu = async () => {
      const trigger = sidebar.getByRole("button", { name: "Workの操作" });
      if (!(await trigger.isVisible()))
        await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
      await trigger.click();
      await page.getByRole("menuitem", { name: "名前を変更", exact: true }).click();
    };
    const input = sidebar.getByRole("textbox", { name: "プロジェクト名" });

    // Esc は取り消し。
    await openMenu();
    await expect(input).toHaveValue("Work");
    await input.fill("Nope");
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    expect(graphOf(app).nodes.work.name).toBe("Work");

    // Enter で確定すると、サイドバーとツリーの両方の名前が変わる。
    await openMenu();
    await input.fill("Office");
    await input.press("Enter");
    await expect.poll(() => graphOf(app).nodes.work.name).toBe("Office");
    await expect(sidebar.getByRole("button", { name: "Office", exact: true })).toBeVisible();
    await expect(
      row(page, "root/work").getByRole("textbox", { name: "Officeのノード名" })
    ).toBeVisible();
  });
});

test("a node can also be placed in the knowledge place in one step, and the place is remembered", async () => {
  const context = createWorkspace();
  await run(context, async (app) => {
    let page = app.window;
    // 置き場所が無いうちは、押せない理由を出す。
    await row(page, "root/work/spec").getByRole("button", { name: "ノード操作を開く" }).click();
    await expect(
      page.getByRole("menuitem", { name: "ナレッジにも置く", exact: true })
    ).toBeDisabled();
    await page.keyboard.press("Escape");

    await rowMenu(page, "root/home", "ナレッジの置き場所にする");
    await expect.poll(() => graphOf(app).knowledgeId).toBe("home");
    // ファイルにも印が残る（`kind: knowledge`）。
    const homeFile = fs.readFileSync(
      path.join(context.workspacePath, "home", "_project.md"),
      "utf8"
    );
    expect(homeFile).toMatch(/^kind: knowledge$/m);

    // いまの置き場所（Work）はそのままに、ナレッジ（Home）にも置く。
    await rowMenu(page, "root/work/spec", "ナレッジにも置く");
    await expect
      .poll(() =>
        graphOf(app)
          .nodes.spec.parents.map((parent) => parent.id)
          .sort()
      )
      .toEqual(["home", "work"]);
    await expect(page.getByText("「Spec」を「Home」にも置きました")).toBeVisible();
    await expect(row(page, "root/home/spec")).toBeVisible();
    await expect(row(page, "root/work/spec")).toBeVisible();

    // 起動し直しても、置き場所は覚えている。
    await app.restart();
    page = app.window;
    await row(page, "root/work/build").getByRole("button", { name: "ノード操作を開く" }).click();
    await expect(
      page.getByRole("menuitem", { name: "ナレッジにも置く", exact: true })
    ).toBeEnabled();
    await page.keyboard.press("Escape");
  });
});

test("putting a node into today shows it under today in the daily list, which opens it", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await rowMenu(page, "root/work/spec", "今日に入れる");
    await expect.poll(() => graphOf(app).nodes.spec.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await page.getByRole("radio", { name: "日ごと" }).click();
    const today = page.getByRole("region", { name: /今日$/ });
    await expect(today).toContainText("Spec");
    // 期限（2026-10-10）を過ぎているので、期限切れの印も付く。
    await expect(today.getByRole("button", { name: /Spec/ })).toContainText("期限切れ");

    await today.getByRole("button", { name: /Spec/ }).click();
    await expect(
      page.getByRole("region", { name: "ノード詳細" }).getByRole("heading", { level: 2 })
    ).toHaveText("Spec");
    // 日ごとの一覧は開いたまま（今日のものを順に片付けられる）。
    await expect(page.getByRole("region", { name: "日ごと" })).toBeVisible();
    // 一覧へは「一覧の出し方」の「一覧」で戻る（「一覧に戻る」は置かない）。
    await expect(page.getByRole("button", { name: "一覧に戻る" })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "日ごと" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await page.getByRole("radio", { name: "一覧", exact: true }).click();
    await expect(row(page, "root/work/spec")).toBeVisible();
  });
});

test("sorting the Inbox: quick capture takes #tags and today, rows offer a one-click 移動…, and recent places move in one click", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.keyboard.press("Control+n");
    const capture = page.getByRole("dialog", { name: "Inboxへクイック追加" });
    await capture.getByRole("textbox").fill("Call Bob #phone #urgent");
    await expect(capture.locator(".TagChip")).toHaveText(["#phone", "#urgent"]);
    await capture.getByRole("switch", { name: "今日に入れる" }).click();
    // 押したあとも入力欄に戻るので、続けて Shift+Enter で足せる。
    await page.keyboard.press("Shift+Enter");
    await expect(capture).toHaveCount(0);
    await expect
      .poll(() => nodesNamed(app, "Call Bob")[0])
      .toMatchObject({ tags: ["phone", "urgent"], today: expect.stringMatching(/^\d{4}-/) });
    const bobId = nodesNamed(app, "Call Bob")[0].id;

    // Inbox の行には「移動…」のアイコンがある（メニューを開かなくてよい）。
    await page.getByRole("button", { name: "Inboxを開く" }).click();
    // 行のまん中は（一覧が狭いと）ステータスの欄になるので、名前の欄を押して選ぶ。
    await select(page, `inbox/${bobId}`);
    await row(page, `inbox/${bobId}`).getByRole("button", { name: "移動…" }).click();
    const dialog = page.getByRole("dialog", { name: "移動先を選ぶ" });
    await dialog.getByRole("textbox", { name: "移動先の親" }).fill("home");
    await dialog.getByRole("textbox", { name: "移動先の親" }).press("Enter");
    await dialog.getByRole("button", { name: "移動", exact: true }).click();
    await expect.poll(() => childrenOf(app, "home")).toContain("Call Bob");

    // 次の項目では、いま使った置き場所が「最近の置き場所」に出て、押せばすぐ移る。
    await select(page, "inbox/idea");
    await row(page, "inbox/idea").getByRole("button", { name: "移動…" }).click();
    await dialog
      .getByRole("group", { name: "最近の置き場所" })
      .getByRole("button", { name: "Home" })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => childrenOf(app, "home")).toContain("Idea");
  });
});

test("the map shows the scope from left to right, opens folded branches and opens a node from its card", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.getByRole("radio", { name: "マップ" }).click();
    const map = page.getByRole("tree", { name: "俯瞰マップ" });
    await expect(map).toContainText("Work");
    await expect(map).not.toContainText("Spec");
    await map.getByRole("button", { name: /^Workの子 \d+ 件を開く$/ }).click();
    await expect(map).toContainText("Spec");
    // 開く・畳むボタンは子が伸びる側にある（左の枝は名前の左、右の枝は名前の右）。
    const sides = await map.evaluate((root) =>
      [...root.querySelectorAll(".Node[data-side]")]
        .filter((node) => node.querySelector(":scope > .Toggle"))
        .map((node) => {
          const toggle = node.querySelector(":scope > .Toggle").getBoundingClientRect();
          const name = node.querySelector(".NodeName").getBoundingClientRect();
          return { side: node.dataset.side, toggleFirst: toggle.right <= name.left + 1 };
        })
    );
    expect(sides.length).toBeGreaterThan(0);
    for (const { side, toggleFirst } of sides) expect(toggleFirst).toBe(side === "left");
    await map.getByRole("button", { name: "Spec", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "ノード詳細" }).getByRole("heading", { level: 2 })
    ).toHaveText("Spec");
    // 選んだまま一覧に戻ると、ツリーにその行がある。
    await page.getByRole("radio", { name: "一覧" }).click();
    await expect(row(page, "root/work/spec")).toBeVisible();
  });
});

test("the map links and re-parents nodes by dragging from the line ends, with undo", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.getByRole("radio", { name: "マップ" }).click();
    const map = page.getByRole("tree", { name: "俯瞰マップ" });
    await map.getByRole("button", { name: /^Workの子 \d+ 件を開く$/ }).click();
    // 開いた子は見える所まで寄せる。離れたラベルどうしをつなぐので、全体を収めてから。
    await expect(map.getByRole("button", { name: "Spec", exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "全体を収める", exact: true }).click();
    const label = (name) =>
      map.locator(".Node", { has: page.getByRole("button", { name, exact: true }) }).first();
    /** ラベルの線の端（出口・入口）から、別のラベルへドラッグする。 */
    async function dragFrom(from, kind, to) {
      await label(from).hover();
      const port = await label(from).locator(`.Port.${kind}`).boundingBox();
      const target = await label(to).getByRole("button", { name: to, exact: true }).boundingBox();
      await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {
        steps: 8,
      });
      await page.mouse.up();
    }

    // Home の出口から Spec へ: Spec が Home の子にもなる（Work の下にも残る）。
    await dragFrom("Home", "Out", "Spec");
    await expect.poll(() => childrenOf(app, "home")).toContain("Spec");
    expect(childrenOf(app, "work")).toContain("Spec");
    await page.getByRole("button", { name: "元に戻す" }).click();
    await expect.poll(() => childrenOf(app, "home")).not.toContain("Spec");

    // Spec の入口（Work からの線の端）を Home へ: 親を付け替える。
    await dragFrom("Spec", "In", "Home");
    await expect.poll(() => childrenOf(app, "home")).toContain("Spec");
    expect(childrenOf(app, "work")).not.toContain("Spec");
  });
});

test("help opens from the sidebar, F1, a pane's ? and settings, and closes one layer at a time", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const help = page.getByRole("dialog", { name: "ヘルプ" });
    const chapter = () => help.getByRole("heading", { level: 3 });

    // サイドバーのいちばん下の「ヘルプ」。
    const sidebar = page.getByRole("button", { name: "サイドバーを表示" });
    if (await sidebar.count()) await sidebar.click();
    await page.getByRole("button", { name: "ヘルプ", exact: true }).click();
    await expect(chapter()).toHaveText("はじめに");
    await help
      .getByRole("navigation", { name: "ヘルプの章" })
      .getByRole("button", { name: "マップ" })
      .click();
    await expect(help).toContainText("何も無い所をダブルクリック");
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);

    // F1 は前に見ていた章で開く。
    await page.keyboard.press("F1");
    await expect(chapter()).toHaveText("マップ");
    await page.keyboard.press("Escape");

    // クイック追加の「?」→「ヘルプで詳しく」。Esc で 1 枚ずつ閉じる。
    await page.keyboard.press("Control+n");
    const capture = page.getByRole("dialog", { name: "Inboxへクイック追加" });
    await capture.getByRole("button", { name: "クイック追加の使い方" }).click();
    await expect(page.getByRole("note", { name: "クイック追加の使い方" })).toContainText("#タグ");
    await page.getByRole("button", { name: "ヘルプで詳しく" }).click();
    await expect(chapter()).toHaveText("クイック追加");
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(capture).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(capture).toHaveCount(0);

    // 設定にはヘルプへの入口を置かない（ヘルプはサイドバーと F1 から開く。重ねない）。
    await page.getByRole("button", { name: "設定を開く" }).click();
    const categories = page.getByRole("navigation", { name: "設定カテゴリ" });
    await expect(categories).not.toContainText("ヘルプ");
    await expect(categories).not.toContainText("ショートカット一覧");
    await page.keyboard.press("Escape");
    await page.keyboard.press("F1");
    // F1 は前に見ていた章（直前のクイック追加の「?」）で開く。
    await expect(chapter()).toHaveText("クイック追加");
    await help.getByRole("button", { name: "ショートカットキー", exact: true }).click();
    await expect(help).toContainText("名前・タグ・本文・添付ファイル名から探す");
  });
});

test("Inbox and 日ごと toggle back, and the map adds a node from its menu and hides completed ones", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const heading = page.getByRole("navigation", { name: "いまの範囲" });

    // Inbox は押し直すと前の範囲へ戻る。日ごとは一覧・マップと並ぶ見方で、ヘッダーには置かない。
    await page.getByRole("button", { name: "Inboxを開く" }).click();
    await expect(heading).toContainText("Inbox");
    await page.getByRole("button", { name: "Inboxを開く" }).click();
    await expect(heading).not.toContainText("Inbox");
    await expect(page.getByRole("button", { name: "日ごと", exact: true })).toHaveCount(0);
    await page.getByRole("radio", { name: "日ごと" }).click();
    await expect(page.getByRole("region", { name: "日ごと" })).toBeVisible();
    // 日ごとからマップへ直接切り替えられる（日ごとは閉じる）。
    await page.getByRole("radio", { name: "マップ" }).click();
    await expect(page.getByRole("region", { name: "日ごと" })).toHaveCount(0);
    await expect(page.getByRole("tree", { name: "俯瞰マップ" })).toBeVisible();
    await page.getByRole("radio", { name: "一覧", exact: true }).click();

    // マップ: ラベルの「…」から子を足し、その場で名前を入れる。
    await page.getByRole("radio", { name: "マップ" }).click();
    const map = page.getByRole("tree", { name: "俯瞰マップ" });
    const work = map.locator(".Node", {
      has: page.getByRole("button", { name: "Work", exact: true }),
    });
    await work.hover();
    await work.getByRole("button", { name: "Workの操作" }).click();
    await page.getByRole("menuitem", { name: /子ノードを追加/ }).click();
    const name = page.getByRole("textbox", { name: "新しいノードの名前" });
    await expect(name).toBeFocused();
    await name.fill("Map Child");
    await name.press("Enter");
    await expect.poll(() => childrenOf(app, "work")).toContain("Map Child");
    await expect(map).toContainText("Map Child");

    // 完了にしたものは、既定では出さない（「完了・キャンセルを表示」で出す）。
    const done = page.getByRole("button", { name: "完了・キャンセルを表示" });
    await expect(done).toHaveAttribute("aria-pressed", "false");
    await work.getByRole("button", { name: "Workの操作" }).click();
    await page.keyboard.press("Escape");
  });
});

test("移動… on a multi-selection moves the selected nodes together, parents only", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    await select(page, "root/work", ["Control"]);
    await row(page, "root/work").hover();
    await row(page, "root/work").getByRole("button", { name: "ノード操作を開く" }).click();
    await page.getByRole("menuitem", { name: /2件 移動…/ }).click();
    const dialog = page.getByRole("dialog", { name: "置き場所を選ぶ" });
    // 親子を選んだら、動かすのは親だけ（子は親と一緒に動く）。
    await expect(dialog.getByRole("heading", { name: "1 件の置き場所" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "置き場所" }).fill("Home");
    await dialog.getByRole("option", { name: /^Home/ }).click();
    await dialog.getByRole("button", { name: "移す" }).click();
    await expect.poll(() => childrenOf(app, "home")).toContain("Work");
    expect(childrenOf(app, "work")).toContain("Spec");
  });
});

test("完全に削除 works for several selected rows at once, with a confirmation and undo", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    await select(page, "root/work/build", ["Control"]);
    await row(page, "root/work/build").hover();
    await row(page, "root/work/build").getByRole("button", { name: "ノード操作を開く" }).click();
    await page.getByRole("menuitem", { name: /2件 完全に削除/ }).click();
    const dialog = page.getByRole("dialog", { name: "完全削除の確認" });
    await expect(dialog).toContainText("2 件を完全削除");
    await dialog.getByRole("button", { name: "完全に削除" }).click();
    await expect.poll(() => childrenOf(app, "work")).not.toContain("Spec");
    expect(childrenOf(app, "work")).not.toContain("Build");
    expect(Object.values(graphOf(app).nodes).some((node) => node.name === "Spec")).toBe(false);
    await page.getByRole("button", { name: "元に戻す" }).first().click();
    await expect.poll(() => childrenOf(app, "work")).toContain("Spec");
  });
});

// 一覧をたたむボタンは置かない。一覧と詳細の間の分割線でたたむ（Home）・戻す（Enter）。
test("the separator folds the list away to give the body the whole width, and brings it back", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    const detail = page.getByRole("region", { name: "ノード詳細" });
    await expect(detail.getByRole("button", { name: "一覧をたたむ", exact: true })).toHaveCount(0);
    const separator = page.getByRole("separator", { name: "ツリーと詳細の幅を変更" });
    const before = await detail.boundingBox();

    await separator.focus();
    await page.keyboard.press("Home");
    await expect(row(page, "root/work/spec")).toBeHidden();
    await expect.poll(async () => (await detail.boundingBox()).width).toBeGreaterThan(before.width);
    // 属性と本文はそのまま使える。
    await expect(detail.getByRole("button", { name: "ノード名を変更（Spec）" })).toBeVisible();

    await separator.focus();
    await page.keyboard.press("Enter");
    await expect(row(page, "root/work/spec")).toBeVisible();
  });
});

// 本文の上は題名だけ。属性・添付・つながりは右の欄で、詳細が広いとき（既定）は本文の
// 横に並べ、狭いときは押したときだけ本文に重ねて出す（Esc でしまう）。
test("the side panel sits beside the body when the detail is wide and overlays it when narrow", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    const detail = page.getByRole("region", { name: "ノード詳細" });
    const panel = detail.getByRole("complementary", { name: "属性", exact: true });
    const toggle = detail.getByRole("button", { name: "属性の欄", exact: true });
    const body = detail.getByLabel("本文", { exact: true });
    await expect(detail.getByRole("tab")).toHaveCount(0);

    // 既定の幅では、欄は本文の横に並んで見えている。
    await expect(panel).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const [panelBox, bodyBox] = [await panel.boundingBox(), await body.boundingBox()];
    expect(bodyBox.x + bodyBox.width).toBeLessThanOrEqual(panelBox.x + 1);
    await toggle.click();
    await expect(panel).toBeHidden();
    await toggle.click();
    await expect(panel).toBeVisible();

    // 一覧を広げて詳細を狭くすると、欄は押したときだけ本文に重ねて出す（本文の幅は変わらない）。
    const separator = page.getByRole("separator", { name: "ツリーと詳細の幅を変更" });
    await separator.focus();
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
    await expect(panel).toBeHidden();
    const bodyWidth = (await body.boundingBox()).width;
    await toggle.click();
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: "ステータス", exact: true })).toBeVisible();
    expect((await body.boundingBox()).width).toBe(bodyWidth);
    await panel.getByRole("button", { name: "ステータス", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
  });
});

// 本文にファイルを落とすと、添付にしたうえで、その場所にリンク（画像は画像）を書く。
// 読んでいるとき（プレビュー）に落としたら本文の最後に足し、詳細全体の受け口と二重に添付しない。
test("files dropped on the body become attachments and are linked in the body", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    const detail = page.getByRole("region", { name: "ノード詳細" });
    const dropOn = (selector, files) =>
      page.evaluate(
        ({ selector, files }) => {
          const target = document.querySelector(selector);
          const box = target.getBoundingClientRect();
          const transfer = new DataTransfer();
          for (const { name, type, text } of files)
            transfer.items.add(new File([text], name, { type }));
          const init = {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
            clientX: box.left + 20,
            clientY: box.top + 12,
          };
          target.dispatchEvent(new DragEvent("dragover", init));
          target.dispatchEvent(new DragEvent("drop", init));
        },
        { selector, files }
      );

    await dropOn(".preview-mode", [{ name: "仕様 v2.pdf", type: "application/pdf", text: "%PDF" }]);
    const link = detail.locator(".preview-mode a.asset-link", { hasText: "仕様 v2.pdf" });
    await expect(link).toBeVisible();
    await expect.poll(() => graphOf(app).nodes.spec.attachments?.length ?? 0).toBe(1);
    const [attachment] = graphOf(app).nodes.spec.attachments;
    expect(attachment.name).toBe("仕様 v2.pdf");
    await expect
      .poll(() =>
        fs.readFileSync(path.join(app.workspacePath, "work", "spec", "_index.md"), "utf8")
      )
      .toContain(`[仕様 v2.pdf](<${attachment.relativePath}>)`);
    expect(
      fs.existsSync(path.join(app.workspacePath, "work", "spec", attachment.relativePath))
    ).toBe(true);
  });
});
