// 絞り込み・並べ替えの組み合わせ。条件を重ね、1 つずつ外し、編集や
// スコープの切り替えと混ぜても、見えている行が条件どおりであることを確かめる。
import { test, expect } from "@playwright/test";
import {
  createWorkspace,
  graphOf,
  projectNodes,
  row,
  run,
  select,
  visibleRows,
  columnSettings,
} from "./support.js";

const filterBox = (page) => page.getByRole("textbox", { name: "ノード一覧を絞り込み" });
const activeFilters = (page) => page.getByRole("status").filter({ hasText: "絞り込み中" });

/** サイドバーからプロジェクト（スコープ）を開く。閉じていれば開く。 */
async function openScope(page, name) {
  const button = page.getByRole("button", { name, exact: true });
  if (!(await button.isVisible()))
    await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
  await button.click();
}

/** 見えている行のうち、`parent`（名前）の直下の行の名前。 */
async function rowsUnder(page, parent) {
  const rows = await visibleRows(page);
  const start = rows.findIndex((entry) => entry.endsWith(`:${parent}`));
  const depth = Number(rows[start].split(":")[0]);
  const result = [];
  for (const entry of rows.slice(start + 1)) {
    const entryDepth = Number(entry.split(":")[0]);
    if (entryDepth <= depth) break;
    if (entryDepth === depth + 1) result.push(entry.slice(entry.indexOf(":") + 1));
  }
  return result;
}

/** ステータスの絞り込みパネルで、指定した状態だけを選ぶ。 */
async function filterStatus(page, labels) {
  await page.getByRole("button", { name: "ステータスフィルター", exact: true }).click();
  const panel = page.locator(".StatusFilterPanel, [aria-label='ステータス フィルター']").first();
  for (const label of labels) await page.getByRole("checkbox", { name: label }).check();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
}

test("text, status and tag filters stack, can be removed one at a time, and clear together", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await filterStatus(page, ["未着手"]);
    // 未着手: Spec と Groceries（と、その祖先）
    await expect(row(page, "root/work/build")).toHaveCount(0);
    await expect(row(page, "root/work/release")).toHaveCount(0);
    await expect(row(page, "root/work/spec")).toBeVisible();
    await expect(row(page, "root/home/groceries")).toBeVisible();

    // 名前でも絞ると、両方を満たす行だけ残る。
    await filterBox(page).fill("Groc");
    await expect(row(page, "root/work/spec")).toHaveCount(0);
    await expect(row(page, "root/home/groceries")).toBeVisible();
    await activeFilters(page).getByRole("button", { name: "検索フィルタ「Groc」を削除" }).click();
    await expect(filterBox(page)).toHaveValue("");
    await expect(row(page, "root/work/spec")).toBeVisible();

    // タグの列を出し、行のタグをクリックすると、タグでも絞り込む。
    await columnSettings(page);
    await page
      .getByRole("dialog", { name: "列の設定" })
      .getByRole("checkbox", { name: "タグ", exact: true })
      .check();
    await page.keyboard.press("Escape");
    await row(page, "root/work/spec")
      .getByRole("button", { name: /design/ })
      .click();
    await expect(row(page, "root/home/groceries")).toHaveCount(0);
    await expect(row(page, "root/work/spec")).toBeVisible();
    await expect(activeFilters(page)).toContainText("未着手");
    await activeFilters(page).getByRole("button", { name: "すべてクリア" }).click();
    await expect(activeFilters(page)).toHaveCount(0);
    expect(await visibleRows(page)).toEqual([
      "0:Workspace",
      "1:Work",
      "2:Spec",
      "2:Build",
      "2:Release",
      "1:Home",
      "2:Groceries",
      "1:Inbox",
      "2:Idea",
    ]);
  });
});

test("clicking another filter right after typing is not swallowed by the pending text filter", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await filterBox(page).fill("Spec");
    await expect(row(page, "root/work/build")).toHaveCount(0);
    // 消した直後（反映待ちのうち）に別の絞り込みを押す。帯の出入りで表が
    // ずれても、押したボタンが効くこと。
    await filterBox(page).fill("");
    await filterStatus(page, ["保留"]);
    await expect(row(page, "root/work/release")).toBeVisible();
    await expect(row(page, "root/work/spec")).toHaveCount(0);
    await expect(filterBox(page)).toHaveValue("");
  });
});

test("filters follow edits and scope changes, and body search finds text inside notes", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await filterStatus(page, ["未着手"]);
    await expect(row(page, "root/work/spec")).toBeVisible();

    // 状態を変えると、条件から外れた行は消える。
    await row(page, "root/work/spec").getByRole("button", { name: "Specのステータス" }).click();
    await page.getByRole("option", { name: "進行中", exact: true }).click();
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("In Progress");
    await expect(row(page, "root/work/spec")).toHaveCount(0);

    // スコープを Home に切り替えても条件は残る。
    await openScope(page, "Home");
    await expect(row(page, "home/groceries")).toBeVisible();
    await activeFilters(page).getByRole("button", { name: "すべてクリア" }).click();

    // 本文検索は、名前に無い語でも本文に含まれていれば残す。
    await openScope(page, "Work");
    await filterBox(page).fill("draft");
    await expect(row(page, "work/spec")).toHaveCount(0);
    // 「本文」の切り替えは、絞り込みの欄に入ったときに出る。
    await page.getByLabel("ノード一覧を絞り込み").focus();
    await page.getByRole("switch", { name: "メモ本文も検索する" }).click();
    await expect(row(page, "work/spec")).toBeVisible();
    await expect(row(page, "work/build")).toHaveCount(0);
    // 本文はその語を含むノードだけが当たる。オフにすると、本文では当たらない。
    await filterBox(page).fill("draft nowhere");
    await expect(row(page, "work/spec")).toHaveCount(0);
    await filterBox(page).fill("DRAFT");
    await expect(row(page, "work/spec")).toBeVisible();
    await page.getByRole("switch", { name: "メモ本文も検索する" }).click();
    await expect(row(page, "work/spec")).toHaveCount(0);
  });
});

test("sorting by name and due date reorders rows without changing the saved order", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const workRows = () => rowsUnder(page, "Work");
    // 押すたびに 降順 → 昇順 → 並べ替えなし（保存されている順）。
    await page.getByRole("button", { name: /^ノード名(を並べ替え|：)/ }).click();
    await expect.poll(workRows).toEqual(["Spec", "Release", "Build"]);
    await page.getByRole("button", { name: /^ノード名(を並べ替え|：)/ }).click();
    await expect.poll(workRows).toEqual(["Build", "Release", "Spec"]);
    await page.getByRole("button", { name: /^ノード名(を並べ替え|：)/ }).click();
    await expect.poll(workRows).toEqual(["Spec", "Build", "Release"]);
    // 期限日の降順。期限の無い行は最後。
    await page.getByRole("button", { name: /^期限日(を並べ替え|：)/ }).click();
    await expect.poll(workRows).toEqual(["Build", "Spec", "Release"]);
    // 並べ替えは表示だけ。保存されている並び順はそのまま。
    const orders = ["spec", "build", "release"].map(
      (id) => graphOf(app).nodes[id].parents[0].order
    );
    expect(orders).toEqual([0, 1, 2]);
    await select(page, "root/work/build");
    await expect(row(page, "root/work/build")).toHaveAttribute("aria-selected", "true");
  });
});

test("completed nodes stay until their notice ends, then hide; the toggle is remembered per project", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const hidden = page.getByTestId("hidden-settled");
    await expect(hidden).toHaveCount(0);

    // 完了にした直後は、通知を出している間だけ行を残す。
    await row(page, "root/work/spec").getByRole("button", { name: "Specのステータス" }).click();
    await page.getByRole("option", { name: "完了", exact: true }).click();
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("Completed");
    await expect(page.getByText("「Spec」を完了にしました。一覧からは隠れます")).toBeVisible();
    await expect(row(page, "root/work/spec")).toBeVisible();

    // 通知が消えると隠れ、一覧の下に隠した数が出る。
    await expect(row(page, "root/work/spec")).toHaveCount(0, { timeout: 15000 });
    await expect(hidden).toContainText("完了・キャンセル 1 件を非表示");

    // ステータスで「完了」を選んで絞り込んだときは隠さない。
    await filterStatus(page, ["完了"]);
    await expect(row(page, "root/work/spec")).toBeVisible();
    await activeFilters(page).getByRole("button", { name: "すべてクリア" }).click();
    await expect(row(page, "root/work/spec")).toHaveCount(0);

    // 「表示する」で出し、その設定はプロジェクトごとに覚える。
    await hidden.getByRole("button", { name: "表示する" }).click();
    await expect(row(page, "root/work/spec")).toBeVisible();
    // 表示しているときも、一覧の下に「表示中」と出して隠す側へ戻れる。
    const shown = page.getByTestId("shown-settled");
    await expect(shown).toContainText("完了・キャンセル 1 件を表示中");
    await shown.getByRole("button", { name: "隠す" }).click();
    await expect(row(page, "root/work/spec")).toHaveCount(0);
    await hidden.getByRole("button", { name: "表示する" }).click();
    // 狭い窓ではツールバーのトグルは「表示と操作」メニューに入る。
    await page.getByRole("button", { name: "表示と操作", exact: true }).click();
    await expect(
      page.getByRole("menuitemcheckbox", { name: "完了・キャンセルを表示", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    // 別のプロジェクトは別の設定（既定は隠す）。
    await openScope(page, "Work");
    await expect(row(page, "work/spec")).toHaveCount(0);
    await hidden.getByRole("button", { name: "表示する" }).click();
    await expect(row(page, "work/spec")).toBeVisible();
    await openScope(page, "Home");
    await openScope(page, "Work");
    await expect(row(page, "work/spec")).toBeVisible();
  });
});

test("a node added while filtering stays visible, marked, until the filter is cleared", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await filterStatus(page, ["未着手"]);
    await select(page, "root/work/spec");
    await page.keyboard.press("Enter");
    // 追加した行は条件（未着手）に合わないが、名前を入れられるよう残る。
    const name = page.getByRole("textbox", { name: "新しいノードのノード名", exact: true });
    await expect(name).toBeFocused();
    await name.fill("Added while filtering");
    await name.press("Enter");
    const added = page.locator(".TableRow[data-row-path]").filter({
      has: page.getByRole("textbox", { name: "Added while filteringのノード名", exact: true }),
    });
    await expect(added).toBeVisible();
    await expect(added.getByRole("img", { name: "絞り込み外" })).toBeVisible();
    // 条件に合わないほかの行は、今までどおり隠れたまま。
    await expect(row(page, "root/work/build")).toHaveCount(0);

    // 絞り込みを外すと、印は消えて普通の行になる。
    await activeFilters(page).getByRole("button", { name: "すべてクリア" }).click();
    await expect(added).toBeVisible();
    await expect(added.getByRole("img", { name: "絞り込み外" })).toHaveCount(0);
    await expect(row(page, "root/work/build")).toBeVisible();
  });
});

test("the created-date column can be shown from the header's right end and sorts rows by when they were made", async () => {
  const nodes = projectNodes().map((item) =>
    item.id === "release" ? { ...item, createdAt: "2025-12-01" } : item
  );
  await run(createWorkspace(nodes), async (app) => {
    const page = app.window;
    // 既定の列は変えない（作成日は出ていない）。
    await expect(page.getByRole("columnheader", { name: /作成日/ })).toHaveCount(0);
    await columnSettings(page);
    await page.getByRole("checkbox", { name: /作成日/ }).check();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: /作成日/ })).toBeVisible();
    // 日付は設定の書式で出る。
    await expect(page.getByLabel("Releaseの作成日")).toHaveText("2025/12/01");
    await expect(page.getByLabel("Specの作成日")).toHaveText("2026/01/01");

    // 作成日で並べる（1 回目は新しい順、2 回目は古い順）。
    await page.getByRole("button", { name: "作成日を並べ替え" }).click();
    await expect.poll(() => rowsUnder(page, "Work")).toEqual(["Spec", "Build", "Release"]);
    await page.getByRole("button", { name: "作成日：降順" }).click();
    await expect.poll(() => rowsUnder(page, "Work")).toEqual(["Release", "Spec", "Build"]);
  });
});

test("探す opens as a modal, searches bodies by default, shows where each hit is, and opens the chosen node", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await page.getByRole("button", { name: /^探す/ }).click();
    const dialog = page.getByRole("dialog", { name: "探す" });
    const input = dialog.getByRole("combobox", { name: "探す" });
    await expect(input).toBeFocused();
    // 「first draft」は Spec の本文にだけある。
    await input.fill("draft");
    const results = dialog.getByRole("listbox", { name: "探した結果" });
    await expect(results.getByRole("option")).toHaveCount(1);
    await expect(results).toContainText("Spec");
    await expect(results).toContainText("Work");
    await expect(results.locator("mark")).toHaveText("draft");
    await results.getByRole("button", { name: /Spec/ }).click();

    // 閉じて、そのノードが選ばれている。
    await expect(dialog).toHaveCount(0);
    await expect(row(page, "root/work/spec")).toHaveAttribute("aria-selected", "true");

    // Ctrl+K でも開け、語の候補を出し、Enter で先頭を開く。Esc で閉じる。
    await page.keyboard.press("Control+k");
    await expect(input).toBeFocused();
    await input.fill("Bui");
    await expect(dialog.getByRole("group", { name: "探す語の候補" })).toContainText("Build");
    await input.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(row(page, "root/work/build")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+k");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // 本文を書いている最中でも Ctrl+K で開ける（リンクの挿入は Ctrl+Shift+K）。
    await page.keyboard.press("Control+k");
    await input.fill("draft");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await input.press("Enter");
    await expect(row(page, "root/work/spec")).toHaveAttribute("aria-selected", "true");
    await page.locator("#detail-panel-body .preview").dblclick();
    await page.locator("#detail-panel-body .cm-content").click();
    await page.keyboard.press("Control+k");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
  });
});

test("the list can dim instead of hide, the path to the selected row is drawn, and the map shares the same filter", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    // 選んだ行への道: 祖先の縦線を濃くし、選んだ行で「└」に止める。
    await select(page, "root/home/groceries");
    await expect(row(page, "root/home/groceries").locator(".PathGuide.PathEnd")).toHaveCount(1);
    await expect(row(page, "root/work").locator(".PathGuide")).toHaveCount(1);
    // 根から Home への線は、手前の Work の枝の行も通る。Home より下の Inbox には通らない。
    await expect(row(page, "root/work/spec").locator(".PathGuide")).toHaveCount(1);
    await expect(row(page, "root/inbox").locator(".PathGuide")).toHaveCount(0);
    // 複数選ぶと、選んだすべての行への道を引く。
    await select(page, "root/work/spec", ["Control"]);
    await expect(row(page, "root/work/spec").locator(".PathGuide.PathEnd")).toHaveCount(1);
    await expect(row(page, "root/home/groceries").locator(".PathGuide.PathEnd")).toHaveCount(1);
    await select(page, "root/home/groceries");

    await filterBox(page).fill("Groc");
    await expect(row(page, "root/work/spec")).toHaveCount(0);
    // 薄くする: 行は消さず、合わない行・道の行を薄くする。
    await activeFilters(page).getByRole("radio", { name: "薄くする" }).click();
    await expect(row(page, "root/work/spec")).toBeVisible();
    await expect(row(page, "root/work/spec")).toHaveClass(/FilterNone/);
    await expect(row(page, "root/home")).toHaveClass(/FilterPath/);
    // 薄くするのは行の中身だけ。木の線は元の濃さのままで、縦線が途切れない。
    await page.mouse.move(0, 0);
    const spec = row(page, "root/work/spec");
    await expect(spec.locator('[data-column="status"]')).toHaveCSS("opacity", "0.35");
    await expect(spec.locator(".TreeLine").first()).toHaveCSS("opacity", "1");
    await expect(spec).toHaveCSS("opacity", "1");
    await expect(row(page, "root/home/groceries")).not.toHaveClass(/Filter(None|Path)/);
    await activeFilters(page).getByRole("radio", { name: "隠す" }).click();
    await expect(row(page, "root/work/spec")).toHaveCount(0);

    // マップに切り替えても同じ絞り込みが効いていて、帯から外せる。「隠す／薄くする」も
    // 一覧と同じ 1 つなので、一覧で選んだ「隠す」のまま。
    await page.getByRole("radio", { name: "マップ" }).click();
    const map = page.getByRole("region", { name: "マップ" });
    await expect(map.getByRole("status").filter({ hasText: "絞り込み中" })).toContainText("Groc");
    await expect(map.getByRole("radio", { name: "隠す" })).toHaveAttribute("aria-checked", "true");
    await map.getByRole("button", { name: "完了", exact: true }).click();
    await expect(map.getByRole("status").filter({ hasText: "絞り込み中" })).toContainText("完了");
    await map.getByRole("button", { name: "すべてクリア" }).click();
    await page.getByRole("radio", { name: "一覧" }).click();
    await expect(row(page, "root/work/spec")).toBeVisible();
    await expect(filterBox(page)).toHaveValue("");
  });
});
