// 見方（一覧・マップ・カラム・日ごと）をまたいで同じに動くこと: 絞り込みの当たり方と
// 押しても外れないこと、マップの選択・キー・メニュー、日ごとの絞り込み、置き場所の印。
import { test, expect } from "@playwright/test";
import { createWorkspace, graphOf, node, projectNodes, rowMenu, run } from "./support.js";

const map = (page) => page.getByRole("tree", { name: "俯瞰マップ" });
const detailTitle = (page) =>
  page.getByRole("region", { name: "ノード詳細" }).getByRole("heading", { level: 2 });
const filterBar = (page) => page.getByRole("status").filter({ hasText: "絞り込み中" });

test("the map filters like the list, keeps the filter when a node is opened, selects several with Ctrl and shows the bulk bar", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.getByRole("radio", { name: "マップ" }).click();
    // 名前で合った Home の子（Groceries）も合う扱い（一覧と同じ）。
    await page.getByRole("textbox", { name: "マップを絞る" }).fill("Home");
    await expect(map(page)).toContainText(/一致 2 件/);

    // マップで押しても絞り込みは外れない（一覧・カラムと同じ）。
    await map(page)
      .getByRole("button", { name: /^Homeの子 \d+ 件を開く$/ })
      .click();
    await map(page).getByRole("button", { name: "Groceries", exact: true }).click();
    await expect(detailTitle(page)).toHaveText("Groceries");
    await expect(filterBar(page)).toBeVisible();

    // Ctrl で足すと、両方が選んだ印になり、一括操作の帯が出る。
    await map(page)
      .getByRole("button", { name: "Home", exact: true })
      .click({ modifiers: ["Control"] });
    await expect(map(page).locator(".Node.Selected")).toHaveCount(2);
    await expect(page.getByRole("toolbar", { name: "一括操作" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "一括操作" })).toContainText("2件選択");
  });
});

test("the map uses the list's keys and menu: arrows move, Ctrl+Enter adds, F2 renames, Delete archives", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.getByRole("radio", { name: "マップ" }).click();
    await map(page)
      .getByRole("button", { name: /^Workの子 \d+ 件を開く$/ })
      .click();
    const work = map(page).getByRole("button", { name: "Work", exact: true });
    await work.click();

    // → で子へ、↓ で隣へ、← で親へ。動いた先が詳細に出る。
    await page.keyboard.press("ArrowRight");
    await expect(map(page).getByRole("button", { name: "Spec", exact: true })).toBeFocused();
    await expect(detailTitle(page)).toHaveText("Spec");
    await page.keyboard.press("ArrowDown");
    await expect(map(page).getByRole("button", { name: "Build", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(work).toBeFocused();

    // Ctrl+Enter で子を足して名前を入れる。
    await page.keyboard.press("Control+Enter");
    const nameField = map(page).locator(".RenameInput");
    await expect(nameField).toBeFocused();
    await nameField.fill("From keys");
    await nameField.press("Enter");
    await expect
      .poll(() => Object.values(graphOf(app).nodes).some((n) => n.name === "From keys"))
      .toBe(true);
    const added = map(page).getByRole("button", { name: "From keys", exact: true });
    await expect(added).toBeFocused();

    // F2 で名前を変え、Delete でアーカイブ（一覧と同じ通知）。
    await page.keyboard.press("F2");
    await expect(nameField).toBeFocused();
    await nameField.fill("Renamed by F2");
    await nameField.press("Enter");
    const renamed = map(page).getByRole("button", { name: "Renamed by F2", exact: true });
    await expect(renamed).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(page.getByText("「Renamed by F2」をアーカイブしました")).toBeVisible();
    await expect(renamed).toHaveCount(0);

    // メニューは一覧と同じ項目（コピー・移動…・別のウィンドウで開く も出る）。
    await map(page).getByRole("button", { name: "Specの操作" }).click();
    const menu = page.getByRole("menu");
    for (const name of [
      "コピー",
      "子ノードとして貼り付け",
      "移動…",
      "別のウィンドウで開く",
      "中心にする",
    ])
      await expect(menu.getByRole("menuitem", { name: new RegExp(name) })).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test("日ごと keeps the filter bar, hides or dims what does not match, marks the open item and opens without clearing", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await rowMenu(page, "root/work/spec", "今日に入れる");
    await rowMenu(page, "root/home/groceries", "今日に入れる");
    await page.getByRole("textbox", { name: "ノード一覧を絞り込み" }).fill("Spec");
    await page.getByRole("radio", { name: "日ごと" }).click();
    const daily = page.getByRole("region", { name: "日ごと" });
    const today = page.getByRole("region", { name: /今日$/ });
    await expect(daily.getByRole("status").filter({ hasText: "絞り込み中" })).toBeVisible();
    await expect(today).toContainText("Spec");
    await expect(today).not.toContainText("Groceries");

    await daily.getByRole("radio", { name: "薄くする" }).click();
    await expect(today.getByRole("button", { name: /Groceries/ })).toHaveClass(/Unmatched/);

    // 合う項目は絞り込んだまま開き、開いている項目に印が付く。
    await today.getByRole("button", { name: /Spec/ }).click();
    await expect(detailTitle(page)).toHaveText("Spec");
    await expect(today.getByRole("button", { name: /Spec/ })).toHaveAttribute(
      "aria-current",
      "true"
    );
    await expect(daily.getByRole("status").filter({ hasText: "絞り込み中" })).toBeVisible();
  });
});

test("a node under two parents carries the same place mark in the list, the columns and the map", async () => {
  const nodes = projectNodes().map((item) =>
    item.id === "spec"
      ? node(
          "spec",
          [
            ["work", 0],
            ["home", 1],
          ],
          { name: "Spec" }
        )
      : item
  );
  await run(createWorkspace(nodes), async (app) => {
    const page = app.window;
    const label = /同じノードが2か所にあります/;
    await expect(
      page.locator('[data-row-path="root/work/spec"]').getByRole("img", { name: label })
    ).toBeVisible();

    await page.getByRole("radio", { name: "カラム" }).click();
    const columns = page.getByRole("region", { name: "カラム表示" });
    await columns.locator('[role="option"][data-path="root/work"]').click();
    await expect(
      columns.locator('[data-path="root/work/spec"]').getByRole("img", { name: label })
    ).toBeVisible();

    await page.getByRole("radio", { name: "マップ" }).click();
    await map(page)
      .getByRole("button", { name: /^Workの子 \d+ 件を開く$/ })
      .click();
    // マップでは名前のボタンの中の絵（読み上げは名前のボタンの説明で伝える）。
    const card = map(page).locator('.Node:not(.Stub)[data-node-id="spec"]');
    await expect(card.locator(".SharedMark")).toBeVisible();
    await expect(card.getByRole("button", { name: "Spec", exact: true })).toHaveAttribute(
      "title",
      label
    );
  });
});
