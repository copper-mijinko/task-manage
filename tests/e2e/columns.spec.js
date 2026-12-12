// カラム表示（Finder のカラム表示に寄せた見方）。列でたどる・キーで動く・上の親を帯に
// 畳む・選択を一覧と共有する・一覧と同じ絞り込み・一覧と同じメニュー／キー／ドラッグ。
import { test, expect } from "@playwright/test";
import { childrenOf, createWorkspace, graphOf, node, projectNodes, row, run } from "./support.js";

/** Spec の下に 3 段の子孫を足した木（帯に畳む深さまで入れる）。 */
function deepNodes() {
  return [
    ...projectNodes(),
    node("outline", [["spec", 0]], { name: "Outline" }),
    node("chapter", [["outline", 0]], { name: "Chapter" }),
    node("section", [["chapter", 0]], { name: "Section" }),
  ];
}

const columnView = (page) => page.getByRole("region", { name: "カラム表示" });
const item = (page, path) => columnView(page).locator(`[role="option"][data-path="${path}"]`);
const pathTrail = (page) => page.getByRole("navigation", { name: "選んでいるノードまでの道" });
const strips = (page) => columnView(page).locator(".Column.Collapsed");

async function openColumns(page) {
  await page.getByRole("radio", { name: "カラム" }).click();
  await expect(columnView(page)).toBeVisible();
}

test("columns follow the selection, keys move through them, upper parents fold into strips and the list shares the selection", async () => {
  await run(createWorkspace(deepNodes()), async (app) => {
    const page = app.window;
    await openColumns(page);

    // 1 本目に根の子。選ぶと中身の列が開き、下の道に出る。
    await item(page, "root/work").click();
    await expect(item(page, "root/work/spec")).toBeVisible();
    await expect(pathTrail(page)).toContainText(/Workspace›\s*Work/);

    // → で中身の先頭、↓ で次、← で親へ。
    await page.keyboard.press("ArrowRight");
    await expect(item(page, "root/work/spec")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(item(page, "root/work/build")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(item(page, "root/work")).toBeFocused();

    // 深く入ると、開いて見せるのは 3 本。上の親の列は、名前を縦に出した帯に畳む。
    await item(page, "root/work/spec").click();
    await item(page, "root/work/spec/outline").click();
    await item(page, "root/work/spec/outline/chapter").click();
    await expect(columnView(page).locator(".Column:not(.Collapsed)")).toHaveCount(3);
    await expect(strips(page).first()).toHaveAccessibleName(/「Work」に戻る/);

    // 帯を押すと、その親まで戻って開き直す。
    await strips(page).first().click();
    await expect(pathTrail(page)).toHaveText(/›\s*Work\s*$/);
    await expect(strips(page)).toHaveCount(0);

    // 選択は一覧と同じもの。一覧に切り替えると同じ行が選ばれていて、開いて見えている。
    await item(page, "root/work/spec").click();
    await item(page, "root/work/spec/outline").click();
    await page.getByRole("radio", { name: "一覧" }).click();
    await expect(row(page, "root/work/spec/outline")).toHaveClass(/Selected/);
  });
});

test("filtering in columns works like the list: hide keeps the matches and the way to them, dim keeps everything, and the setting is one for every view", async () => {
  await run(createWorkspace(deepNodes()), async (app) => {
    const page = app.window;
    await openColumns(page);
    await page.getByRole("textbox", { name: "ノード一覧を絞り込み" }).fill("Section");

    // 「隠す」（既定）: 一覧と同じく、合うノードとそこへの道の親だけが列に残る。
    await expect(item(page, "root/work")).toBeVisible();
    await expect(item(page, "root/home")).toHaveCount(0);
    await expect(item(page, "root/inbox")).toHaveCount(0);
    await item(page, "root/work").click();
    await expect(item(page, "root/work/spec")).toBeVisible();
    await expect(item(page, "root/work/build")).toHaveCount(0);

    // 「薄くする」: 何も消さず、道は薄く、合わないものはもっと薄く（一覧と同じ当たり方）。
    const filters = page.getByRole("status").filter({ hasText: "絞り込み中" });
    await filters.getByRole("radio", { name: "薄くする" }).click();
    await expect(item(page, "root/home")).toHaveClass(/DimNone/);
    await expect(item(page, "root/work")).toHaveClass(/DimPath/);
    await expect(item(page, "root/work/build")).toHaveClass(/DimNone/);

    // 列をたどると、合うノードまで入れる。
    await filters.getByRole("radio", { name: "隠す" }).click();
    await item(page, "root/work").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(item(page, "root/work/spec/outline/chapter/section")).toBeFocused();

    // 「隠す／薄くする」は一覧・カラム・マップで 1 つ。
    await filters.getByRole("radio", { name: "薄くする" }).click();
    await page.getByRole("radio", { name: "マップ" }).click();
    await expect(
      page.getByRole("region", { name: "マップ" }).getByRole("radio", { name: "薄くする" })
    ).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "一覧" }).click();
    await expect(filters.getByRole("radio", { name: "薄くする" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });
});

test("columns use the list's menu, keys and drag: add and name a child, archive with Delete, paste, place under another parent with Ctrl and move with a drop", async () => {
  await run(createWorkspace(deepNodes()), async (app) => {
    const page = app.window;
    await openColumns(page);
    await item(page, "root/work").click();

    // 右クリックで一覧と同じメニュー。子を足すと、その場で名前を入れる。
    await item(page, "root/work/release").click({ button: "right" });
    await page.getByRole("menuitem", { name: /子ノードを追加/ }).click();
    const rename = columnView(page).getByRole("textbox", { name: "ノード名" });
    await rename.fill("Notes");
    await rename.press("Enter");
    await expect.poll(() => childrenOf(app, "release")).toEqual(["Notes"]);

    // Ctrl+C → Ctrl+V で、選んだノードの子として貼り付ける。
    await item(page, "root/work/build").click();
    await page.keyboard.press("Control+c");
    await item(page, "root/work/release").click();
    await page.keyboard.press("Control+v");
    await expect.poll(() => childrenOf(app, "release")).toHaveLength(2);

    // Delete でアーカイブ（知らせから元に戻せる）。
    await item(page, "root/work/build").click();
    await page.keyboard.press("Delete");
    await expect.poll(() => graphOf(app).nodes.build.archived).toBe(true);
    await expect(page.getByRole("status").filter({ hasText: "アーカイブしました" })).toBeVisible();

    // Ctrl を押しながら落とすと、いまの場所はそのままに、そこにも置く。
    await page.keyboard.down("Control");
    await item(page, "root/work/spec").dragTo(item(page, "root/home"));
    await page.keyboard.up("Control");
    await expect.poll(() => childrenOf(app, "home")).toContain("Spec");
    await expect.poll(() => childrenOf(app, "work")).toContain("Spec");

    // ふつうに落とすと、一覧と同じく「移動／子孫もコピー」を選ぶ。
    await item(page, "root/work/release").dragTo(item(page, "root/inbox"));
    await page
      .getByRole("dialog", { name: "ドロップ操作を選択" })
      .getByRole("button", { name: "移動", exact: true })
      .click();
    await expect.poll(() => childrenOf(app, "inbox")).toContain("Release");
    await expect.poll(() => childrenOf(app, "work")).not.toContain("Release");
  });
});
