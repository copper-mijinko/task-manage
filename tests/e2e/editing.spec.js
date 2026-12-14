// よく使う編集操作（行のメニュー・キーボード・元に戻す）を、組み合わせて通す。
import { test, expect } from "@playwright/test";
import {
  childrenOf,
  createWorkspace,
  graphOf,
  node,
  nodesNamed,
  overflow,
  row,
  rowMenu,
  run,
  saved,
  select,
  visibleRows,
  links,
  hideInspector,
  projectNodes,
} from "./support.js";

/** 名前入力中のノード名を確定する（追加直後は名前の入力になる）。 */
async function typeName(page, name) {
  const input = page.locator('.TableRow input[type="text"]:focus');
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press("Enter");
}

test("row menu: add, rename, move, indent and outdent persist, then undo and redo walk back in order", async () => {
  await run(createWorkspace(), async (app) => {
    let page = app.window;
    await rowMenu(page, "root/work/spec", "子ノードを追加");
    await typeName(page, "Draft");
    await expect.poll(() => childrenOf(app, "spec")).toEqual(["Draft"]);

    await rowMenu(page, "root/work/spec", "下にノードを追加");
    await typeName(page, "Review");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "Review", "Build", "Release"]);
    const review = nodesNamed(app, "Review")[0].id;

    await rowMenu(page, `root/work/${review}`, "下に移動");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "Build", "Review", "Release"]);

    await rowMenu(page, `root/work/${review}`, "インデント");
    await expect.poll(() => childrenOf(app, "build")).toEqual(["Review"]);

    await rowMenu(page, `root/work/build/${review}`, "アウトデント");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "Build", "Review", "Release"]);

    await rowMenu(page, `root/work/${review}`, "名前を変更");
    await typeName(page, "Review 2");
    await expect.poll(() => nodesNamed(app, "Review 2").length).toBe(1);
    await saved(page);

    // 元に戻すは、行った順の逆にたどる（入力欄の外で Ctrl+Z）。
    await select(page, "root/work/release");
    const undo = async (expected) => {
      await page.keyboard.press("Control+z");
      await expect.poll(expected.read).toEqual(expected.value);
    };
    await undo({ read: () => nodesNamed(app, "Review").length, value: 1 });
    await undo({ read: () => childrenOf(app, "build"), value: ["Review"] });
    await undo({ read: () => childrenOf(app, "build"), value: [] });
    await undo({
      read: () => childrenOf(app, "work"),
      value: ["Spec", "Review", "Build", "Release"],
    });
    await page.keyboard.press("Control+y");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "Build", "Review", "Release"]);

    await app.restart();
    page = app.window;
    expect(childrenOf(app, "work")).toEqual(["Spec", "Build", "Review", "Release"]);
    expect(childrenOf(app, "spec")).toEqual(["Draft"]);
    await expect(row(page, `root/work/${review}`)).toBeVisible();
  });
});

/** いま操作している（Tab の停留点になっている）行の経路。 */
const activeRow = (page) =>
  page.locator('.TableRow[tabindex="0"]').evaluate((element) => element.dataset.rowPath);

test("keyboard: arrows move and expand, Ctrl+C / Ctrl+V copy a subtree, Ctrl+A and Delete archive the selection", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => activeRow(page)).toBe("root/work/build");
    await page.keyboard.press("Home");
    await expect.poll(() => activeRow(page)).toBe("root");
    await page.keyboard.press("End");
    await expect.poll(() => activeRow(page)).toBe("root/inbox/idea");

    // 左で親へ戻り、もう一度左で畳む。右で開き直し、もう一度右で最初の子へ。
    await select(page, "root/work/spec");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeRow(page)).toBe("root/work");
    await page.keyboard.press("ArrowLeft");
    await expect(row(page, "root/work/spec")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(row(page, "root/work/spec")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeRow(page)).toBe("root/work/spec");

    // コピーして別のプロジェクトへ貼る。複製は元と独立して編集できる。
    // 画面が変わらないコピーは、通知で何を写したかを知らせる。
    await page.keyboard.press("Control+c");
    await expect(
      page.getByRole("status").filter({ hasText: "「Spec」をコピーしました" })
    ).toBeVisible();
    await select(page, "root/home");
    await page.keyboard.press("Control+v");
    await expect.poll(() => childrenOf(app, "home")).toEqual(["Groceries", "Spec のコピー"]);
    const copy = nodesNamed(app, "Spec のコピー")[0];
    expect(copy.body).toBe(graphOf(app).nodes.spec.body);
    await rowMenu(page, `root/home/${copy.id}`, "名前を変更");
    await typeName(page, "Spec (home)");
    await expect.poll(() => nodesNamed(app, "Spec (home)").length).toBe(1);
    expect(graphOf(app).nodes.spec.name).toBe("Spec");

    // Ctrl+A で見えている行をすべて選び、Esc で解除する。
    await select(page, "root/work/spec");
    await page.keyboard.press("Control+a");
    await expect(page.getByRole("toolbar", { name: "一括操作" })).toContainText("件選択");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("toolbar", { name: "一括操作" })).toHaveCount(0);

    // 2 行を選んで Delete → 確認なしでどちらもアーカイブされ、表示から消える。
    await select(page, "root/work/build");
    await select(page, "root/work/release", ["Control"]);
    await page.keyboard.press("Delete");
    await expect(
      page.getByRole("status").filter({ hasText: "2 件をアーカイブしました" })
    ).toBeVisible();
    await expect
      .poll(() => [graphOf(app).nodes.build.archived, graphOf(app).nodes.release.archived])
      .toEqual([true, true]);
    await expect(row(page, "root/work/build")).toHaveCount(0);
    await expect(row(page, "root/work/release")).toHaveCount(0);
    expect(await visibleRows(page)).toContain("2:Spec");
  });
});

test("detail pane: name, status, dates, tags and body edits save, reject an inverted range, and undo across a restart", async () => {
  await run(createWorkspace(), async (app) => {
    let page = app.window;
    await select(page, "root/work/spec");
    await links(page);
    await page.getByRole("button", { name: "編集", exact: true }).click();
    const detail = page.getByRole("region", { name: "ノード詳細" });

    await detail.getByRole("textbox", { name: "ノード名", exact: true }).fill("Spec v2");
    await detail.getByRole("textbox", { name: "ノード名", exact: true }).press("Enter");
    await expect.poll(() => graphOf(app).nodes.spec.name).toBe("Spec v2");

    await detail.getByRole("button", { name: "ステータス", exact: true }).click();
    await page.getByRole("option", { name: "完了", exact: true }).click();
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("Completed");

    await detail.getByLabel("開始日", { exact: true }).fill("2026-10-05");
    await expect.poll(() => graphOf(app).nodes.spec.startDate).toBe("2026-10-05");

    // 期限が開始より前になる変更は受け付けず、理由を日本語で出す。ファイルは
    // 変わっていないので、ヘッダーは「保存失敗」にならない。
    await detail.getByLabel("期限日", { exact: true }).fill("2026-10-01");
    await expect(page.getByRole("alert")).toContainText("開始日が期限日より後になっています");
    await expect(page.getByRole("alert")).not.toContainText("Error invoking");
    await expect(page.getByRole("status").filter({ hasText: "保存済み" })).toBeVisible();
    expect(graphOf(app).nodes.spec.dueDate).toBe("2026-10-10");
    await detail.getByLabel("期限日", { exact: true }).fill("2026-10-12");
    await expect.poll(() => graphOf(app).nodes.spec.dueDate).toBe("2026-10-12");
    await saved(page);

    const tags = detail.getByRole("textbox", { name: "ノードのタグ" });
    await tags.fill("urgent");
    await tags.press("Enter");
    // 追加の結果が画面に出てから外す（古い一覧から組み立てた変更で、追加が消えないように）。
    await expect(detail.getByRole("button", { name: "タグ urgent を外す" })).toBeVisible();
    await detail.getByRole("button", { name: "タグ design を外す" }).click();
    await expect.poll(() => graphOf(app).nodes.spec.tags).toEqual(["urgent"]);

    // ツリーの行にも同じ値が出る。
    const specRow = row(page, "root/work/spec");
    await expect(specRow.getByRole("textbox", { name: "Spec v2のノード名" })).toBeVisible();
    // 一覧の日付は設定の書式（既定は 2026/10/12）で、今年なら年を省く（10/12）。
    await expect(specRow.getByRole("button", { name: "Spec v2の期限日" })).toHaveText(
      new Date().getFullYear() === 2026 ? "10/12" : "2026/10/12"
    );
    await hideInspector(page);
    await page.getByRole("button", { name: /^メモ表示モード：/ }).click();
    await page.getByRole("option", { name: "編集", exact: true }).click();
    await page.locator(".cm-content").fill("# Spec\n\nsecond draft");
    await expect.poll(() => graphOf(app).nodes.spec.body).toBe("# Spec\n\nsecond draft");
    await saved(page);

    // 履歴はファイルに残るので、起動し直しても元に戻せる。
    await app.restart();
    page = app.window;
    await select(page, "root/work/release");
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.body).toBe("# Spec\n\nfirst draft");
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.tags).toEqual(["design", "urgent"]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.tags).toEqual(["design"]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.dueDate).toBe("2026-10-10");
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.startDate).toBeUndefined();
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("Open");
    await page.keyboard.press("Control+z");
    await expect.poll(() => graphOf(app).nodes.spec.name).toBe("Spec");
    await expect(
      row(page, "root/work/spec").getByRole("textbox", { name: "Specのノード名" })
    ).toBeVisible();
  });
});

/** いまフォーカスのある行の名前（名前の入力中なら "editing"）。 */
const focusedRowName = (page) =>
  page.evaluate(() => {
    if (document.querySelector('.TableRow input[type="text"]:focus')) return "editing";
    const active = document.activeElement;
    return active?.getAttribute("role") === "row"
      ? active.querySelector('input[type="text"]').value
      : null;
  });

/**
 * Work の下に見えている行（「深さ:名前」）。ファイルは画面より先に書き換わるので、
 * ディスクだけを見て次のキーを押すと、画面が追いつく前のキーが取りこぼされる。
 * 次のキーの前に、画面にも結果が出るのを待つ。
 */
const shownUnderWork = async (page) => {
  const rows = await visibleRows(page);
  return rows.slice(rows.indexOf("1:Work") + 1, rows.indexOf("1:Home"));
};

test("keyboard editing: Enter adds and keeps going, Ctrl+Enter adds a child, F2 renames, Tab and Alt+arrows move", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");

    // Enter で下に追加 → 名前を入れて Enter → フォーカスは新しい行に戻り、
    // もう一度 Enter で続けて追加できる。
    await page.keyboard.press("Enter");
    await typeName(page, "One");
    await expect.poll(() => focusedRowName(page)).toBe("One");
    await page.keyboard.press("Enter");
    await typeName(page, "Two");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "One", "Two", "Build", "Release"]);
    await expect.poll(() => focusedRowName(page)).toBe("Two");

    // Tab でインデント（One の子に）、Shift+Tab で戻す。フォーカスは動いた行に付いていく。
    await page.keyboard.press("Tab");
    await expect.poll(() => childrenOf(app, nodesNamed(app, "One")[0].id)).toEqual(["Two"]);
    await expect
      .poll(() => shownUnderWork(page))
      .toEqual(["2:Spec", "2:One", "3:Two", "2:Build", "2:Release"]);
    await expect.poll(() => focusedRowName(page)).toBe("Two");
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "One", "Two", "Build", "Release"]);
    await expect
      .poll(() => shownUnderWork(page))
      .toEqual(["2:Spec", "2:One", "2:Two", "2:Build", "2:Release"]);
    await expect.poll(() => focusedRowName(page)).toBe("Two");

    // Alt+↑ / Alt+↓ で兄弟の中を動く。
    await page.keyboard.press("Alt+ArrowUp");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "Two", "One", "Build", "Release"]);
    await expect
      .poll(() => shownUnderWork(page))
      .toEqual(["2:Spec", "2:Two", "2:One", "2:Build", "2:Release"]);
    await expect.poll(() => focusedRowName(page)).toBe("Two");
    await page.keyboard.press("Alt+ArrowDown");
    await expect
      .poll(() => childrenOf(app, "work"))
      .toEqual(["Spec", "One", "Two", "Build", "Release"]);
    await expect
      .poll(() => shownUnderWork(page))
      .toEqual(["2:Spec", "2:One", "2:Two", "2:Build", "2:Release"]);
    await expect.poll(() => focusedRowName(page)).toBe("Two");

    // F2 で名前を変え、Esc で取り消すと元の名前のまま行にフォーカスが戻る。
    await page.keyboard.press("F2");
    await expect.poll(() => focusedRowName(page)).toBe("editing");
    await page.keyboard.press("Escape");
    await expect.poll(() => focusedRowName(page)).toBe("Two");
    await page.keyboard.press("F2");
    await typeName(page, "Two renamed");
    await expect.poll(() => nodesNamed(app, "Two renamed").length).toBe(1);

    // Ctrl+Enter で子に追加。
    await page.keyboard.press("Control+Enter");
    await typeName(page, "Child");
    await expect
      .poll(() => childrenOf(app, nodesNamed(app, "Two renamed")[0].id))
      .toEqual(["Child"]);

    // メニューにもキーが出る（名前には混ざらない）。
    await rowMenu(page, "root/work/spec", "名前を変更");
    await page.keyboard.press("Escape");
    await row(page, "root/work/spec").getByRole("button", { name: "ノード操作を開く" }).click();
    await expect(page.getByRole("menuitem", { name: "インデント", exact: true })).toHaveAttribute(
      "aria-keyshortcuts",
      "Tab"
    );
    await page.keyboard.press("Escape");
  });
});

test("detail edit mode stays on across rows; archive needs no confirmation and its notice undoes it; undo says what it reverted", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const detail = page.getByRole("region", { name: "ノード詳細" });
    await select(page, "root/work/spec");
    await links(detail);
    await detail.getByRole("button", { name: "編集", exact: true }).click();
    await expect(detail.getByRole("textbox", { name: "ノード名", exact: true })).toHaveValue(
      "Spec"
    );
    // 別の行へ移っても編集モードのまま。
    await select(page, "root/work/build");
    await expect(detail.getByRole("textbox", { name: "ノード名", exact: true })).toHaveValue(
      "Build"
    );

    // アーカイブは確認なし。通知の「元に戻す」で戻る。
    await select(page, "root/work/release");
    await page.keyboard.press("Delete");
    const archived = page
      .getByRole("status")
      .filter({ hasText: "「Release」をアーカイブしました" });
    await expect(archived).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => graphOf(app).nodes.release.archived).toBe(true);
    // 選択は次の行へ移り、詳細ペインは空にならない（編集モードのまま次の行を見られる）。
    await expect(detail.getByRole("textbox", { name: "ノード名", exact: true })).toHaveValue(
      "Home"
    );
    await archived.getByRole("button", { name: "元に戻す" }).click();
    await expect.poll(() => graphOf(app).nodes.release.archived).toBeFalsy();
    await expect(row(page, "root/work/release")).toBeVisible();

    // 元に戻す / やり直すは、変わったノードの名前を知らせる。
    await rowMenu(page, "root/work/spec", "名前を変更");
    await typeName(page, "Spec 2");
    await expect.poll(() => graphOf(app).nodes.spec.name).toBe("Spec 2");
    await select(page, "root/home");
    await page.keyboard.press("Control+z");
    await expect(
      page.getByRole("status").filter({ hasText: "元に戻しました：「Spec」" })
    ).toBeVisible();
    await page.keyboard.press("Control+y");
    await expect(
      page.getByRole("status").filter({ hasText: "やり直しました：「Spec 2」" })
    ).toBeVisible();

    // 完全削除は、これまでどおり確認する。
    await overflow(page, "アーカイブ済みを表示", "menuitemcheckbox");
    await select(page, "root/work/release");
    await page.keyboard.press("Delete");
    // 1 回目の Delete はアーカイブ（書くのは後から）。アーカイブ済みになったのを見てから
    // 2 回目を押す（Delete は、押したときの状態でアーカイブか完全削除かを決める）。
    await expect(
      page.getByRole("status").filter({ hasText: "「Release」をアーカイブしました" })
    ).toBeVisible();
    await expect.poll(() => graphOf(app).nodes.release.archived).toBe(true);
    await select(page, "root/work/release");
    await page.keyboard.press("Delete");
    await expect(page.getByText("完全削除の確認")).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test("focus stays usable after archive, undo and a status change, and F6 moves between the tree and the detail pane", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const focused = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body) return "body";
        return active.getAttribute("role") === "row"
          ? `row:${active.dataset.rowPath}`
          : active.getAttribute("aria-label") || active.tagName;
      });

    // アーカイブした行の次の行にフォーカスが移り、そのまま矢印キーが効く。
    await select(page, "root/work/build");
    await page.keyboard.press("Delete");
    await expect.poll(focused).toBe("row:root/work/release");
    await page.keyboard.press("ArrowUp");
    await expect.poll(focused).toBe("row:root/work/spec");
    await page.keyboard.press("Control+z");
    await expect(row(page, "root/work/build")).toBeVisible();
    await expect.poll(focused).toMatch(/^row:/);

    // ステータスを選ぶと、開いたボタンへ戻る。
    await row(page, "root/work/spec").getByRole("button", { name: "Specのステータス" }).click();
    await page.getByRole("option", { name: "完了", exact: true }).click();
    await expect.poll(focused).toBe("Specのステータス");

    // F6 で詳細ペインへ、もう一度で行へ戻る。
    await select(page, "root/work/spec");
    await page.keyboard.press("F6");
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.querySelector("section.node-detail")?.contains(document.activeElement)
        )
      )
      .toBe(true);
    await page.keyboard.press("F6");
    await expect.poll(focused).toBe("row:root/work/spec");
  });
});

test("a Quill body stays in edit mode when another node is selected", async () => {
  const nodes = [
    node("root", [], { name: "Workspace" }),
    node("a", [["root", 0]], { name: "A", body: "<p>alpha</p>", format: "quill" }),
    node("b", [["root", 1]], { name: "B", body: "<p>beta</p>", format: "quill" }),
  ];
  await run(createWorkspace(nodes), async (app) => {
    const page = app.window;
    const bodyToolbar = page.locator("section.node-detail .body-toolbar");
    await select(page, "root/a");
    await bodyToolbar.getByRole("button", { name: "編集", exact: true }).click();
    await expect(
      bodyToolbar.getByRole("button", { name: "プレビュー", exact: true })
    ).toBeVisible();
    // 別のノードへ移っても、本文は編集できるまま。
    await select(page, "root/b");
    await expect(
      bodyToolbar.getByRole("button", { name: "プレビュー", exact: true })
    ).toBeVisible();
    await expect(page.locator("section.node-detail .ql-editor")).toHaveAttribute(
      "contenteditable",
      "true"
    );
  });
});

test("Esc right after adding cancels the new node, and Ctrl+X then Ctrl+V moves a node", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    const before = Object.keys(graphOf(app).nodes).length;

    // 追加直後の名前入力を Esc で取り消すと、ノードも残らない。
    await select(page, "root/work/spec");
    await page.keyboard.press("Enter");
    await expect(page.locator('.TableRow input[type="text"]:focus')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => Object.keys(graphOf(app).nodes).length).toBe(before);
    expect(nodesNamed(app, "新しいノード")).toEqual([]);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-row-path")))
      .toBe("root/work/spec");

    // 名前を付けてからの Esc（F2 の取り消し）はノードを消さない。
    await page.keyboard.press("F2");
    await page.keyboard.press("Escape");
    expect(graphOf(app).nodes.spec.name).toBe("Spec");

    // 切り取って別の親に貼ると、複製ではなく移動になる。
    await select(page, "root/inbox/idea");
    await page.keyboard.press("Control+x");
    await expect(
      page.getByRole("status").filter({ hasText: "「Idea」を切り取りました" })
    ).toBeVisible();
    await select(page, "root/work");
    await page.keyboard.press("Control+v");
    await expect.poll(() => childrenOf(app, "work")).toContain("Idea");
    expect(childrenOf(app, "inbox")).toEqual([]);
    expect(Object.keys(graphOf(app).nodes).length).toBe(before);
    expect(graphOf(app).nodes.idea.parents.map((parent) => parent.id)).toEqual(["work"]);
  });
});

test("the separate detail window shows the archive notice and its undo", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/release");
    const opened = app.electronApp.waitForEvent("window");
    await page.getByRole("button", { name: "ノード詳細の操作" }).click();
    await page.getByRole("menuitem", { name: "別のウィンドウで開く", exact: true }).click();
    const detail = await opened;
    await detail.getByRole("button", { name: "ノード詳細の操作" }).click();
    await detail.getByRole("menuitem", { name: "アーカイブ", exact: true }).click();
    // 確認を挟まない操作なので、別ウィンドウでも通知と「元に戻す」を出す。
    const archived = detail
      .getByRole("status")
      .filter({ hasText: "「Release」をアーカイブしました" });
    await expect(archived).toBeVisible();
    await expect.poll(() => graphOf(app).nodes.release.archived).toBe(true);
    await archived.getByRole("button", { name: "元に戻す" }).click();
    await expect.poll(() => graphOf(app).nodes.release.archived).toBeFalsy();
  });
});

test("the Markdown toolbar overflows into ⋯ when narrow, and Esc closes only the menu", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    await page.getByRole("button", { name: /^メモ表示モード：/ }).click();
    await page.getByRole("option", { name: "編集", exact: true }).click();
    const toolbar = page.locator("section.node-detail .edit-bar .toolbar");
    await expect(toolbar.getByRole("button", { name: "字下げ", exact: true })).toBeVisible();

    // 幅が足りないときは折り返さず、あふれたボタンを「⋯」の「書式」へ回す。
    await toolbar.evaluate((el) => {
      el.style.flex = "0 0 auto";
      el.style.width = "260px";
    });
    await expect(toolbar.getByRole("button", { name: "字下げ", exact: true })).toHaveCount(0);
    const tops = await toolbar
      .locator(":scope > button, :scope > .tool-menu")
      .evaluateAll(
        (els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size
      );
    expect(tops).toBe(1);
    await toolbar.getByRole("button", { name: "その他の編集操作" }).click();
    const menu = page.getByRole("menu", { name: "その他の編集操作" });
    await expect(menu.getByRole("menuitem", { name: "字下げ", exact: true })).toBeVisible();

    // Esc はメニューだけを閉じ、後ろの一覧の選択は外さない。
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(row(page, "root/work/spec")).toHaveAttribute("aria-selected", "true");
  });
});

test("the row menu opens that row's node in another window without selecting it first", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    const opened = app.electronApp.waitForEvent("window");
    await rowMenu(page, "root/work/build", "別のウィンドウで開く");
    const detailWindow = await opened;
    await expect(
      detailWindow.getByRole("region", { name: "ノード詳細" }).locator("h2")
    ).toContainText("Build");
    // 本体の選択はそのまま。
    await expect(row(page, "root/work/spec")).toHaveAttribute("aria-selected", "true");
  });
});

test("middle-clicking a row opens that row's node in another window", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    const opened = app.electronApp.waitForEvent("window");
    await row(page, "root/work/build").click({ button: "middle", position: { x: 80, y: 10 } });
    const detailWindow = await opened;
    await expect(
      detailWindow.getByRole("region", { name: "ノード詳細" }).locator("h2")
    ).toContainText("Build");
    await expect(row(page, "root/work/spec")).toHaveAttribute("aria-selected", "true");
  });
});

// 本文の読み取り表示: 表示の切り替えは本文の上の 1 行に置き、本文はその下から全幅を
// 使う（右を空けない）。スクロールするのは本文だけで、切り替えは同じ場所に残る。コードブロックは文章の上限を超えて表示領域いっぱいまで使う。属性の欄とサイドバーは端の区切り線で幅を変えられ、
// 起動し直しても保つ。
test("the body preview starts below the mode switch row and lets code blocks use the full width; inspector and sidebar widths are kept", async () => {
  const nodes = projectNodes().map((item) =>
    item.id === "spec"
      ? {
          ...item,
          body:
            "長い文章の行です。表示の切り替えの下に潜らないかを確かめるために、ここに十分に長い文章を書いておきます。さらに続けて右端まで届くようにします。もう少し続けます。\n\n" +
            "```js\nconst veryLongLine = someFunctionCall(argumentOne, argumentTwo, argumentThree, argumentFour, argumentFive, argumentSix, argumentSeven, argumentEight);\n```\n\n" +
            Array.from(
              { length: 40 },
              (_, index) => `スクロールを確かめる段落 ${index + 1}。`
            ).join("\n\n"),
        }
      : item
  );
  await run(createWorkspace(nodes), async (app) => {
    let page = app.window;
    await select(page, "root/work/spec");
    await page.getByRole("button", { name: /^メモ表示モード：/ }).click();
    await page.getByRole("option", { name: "プレビュー", exact: true }).click();
    const preview = page.locator(".preview-mode .preview");
    await expect(preview.locator("pre")).toBeVisible();
    const measure = () =>
      preview.evaluate((root) => {
        const trigger = root.parentElement
          .querySelector(".memo-mode-trigger")
          .getBoundingClientRect();
        const paragraph = root.querySelector("p").getBoundingClientRect();
        const code = root.querySelector("pre").getBoundingClientRect();
        return {
          triggerLeft: trigger.left,
          triggerRight: trigger.right,
          triggerBottom: trigger.bottom,
          textRight: paragraph.right,
          textTop: paragraph.top,
          textWidth: paragraph.width,
          codeRight: code.right,
          codeWidth: code.width,
        };
      });
    let size = await measure();
    // 本文は切り替えの行の下から始まり、右は切り替えの下まで使う。
    expect(size.textTop).toBeGreaterThanOrEqual(size.triggerBottom);
    expect(size.textRight).toBeGreaterThan(size.triggerLeft);

    // 本文をスクロールしても、切り替えは同じ場所にあり、本文はその行の下だけに出る。
    const scrolled = await preview.evaluate((root) => {
      const trigger = () => root.parentElement.querySelector(".memo-mode-trigger");
      const before = trigger().getBoundingClientRect();
      root.scrollTop = 300;
      const after = trigger().getBoundingClientRect();
      return {
        scrollTop: root.scrollTop,
        moved: Math.abs(after.top - before.top) + Math.abs(after.left - before.left),
        bodyTop: root.getBoundingClientRect().top,
        triggerBottom: after.bottom,
      };
    });
    expect(scrolled.scrollTop).toBeGreaterThan(0);
    expect(scrolled.moved).toBe(0);
    expect(scrolled.bodyTop).toBeGreaterThanOrEqual(scrolled.triggerBottom);
    await preview.evaluate((root) => (root.scrollTop = 0));

    // 一覧をたたんで詳細を広くすると、文章は上限で止まり、コードブロックはさらに広がる。
    const split = page.getByRole("separator", { name: "ツリーと詳細の幅を変更" });
    await split.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => (await measure()).codeWidth)
      .toBeGreaterThan(size.codeWidth + 100);
    size = await measure();
    expect(size.textWidth).toBeLessThanOrEqual(800);
    expect(size.codeWidth).toBeGreaterThan(size.textWidth + 40);
    expect(size.codeRight).toBeGreaterThan(size.triggerRight - 40);
    await split.focus();
    await page.keyboard.press("Enter");

    // 属性の欄: 左端の区切り線を左へ引くと広がる。
    const inspector = page.getByRole("complementary", { name: "属性", exact: true });
    const inspectorWidth = async () => Math.round((await inspector.boundingBox()).width);
    const startInspector = await inspectorWidth();
    const edge = page.getByRole("separator", { name: "属性の欄の幅を変更" });
    let box = await edge.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 30, box.y + 100, { steps: 5 });
    await page.mouse.up();
    await expect.poll(inspectorWidth).toBe(startInspector + 30);
    // 本文に残す幅（432px）より狭くはしない（上限で止まる）。
    expect(Number(await edge.getAttribute("aria-valuemax"))).toBeLessThanOrEqual(
      Math.round((await page.locator(".detail-main").boundingBox()).width) - 432 + 1
    );

    // サイドバー: 右端の区切り線を右へ引くと広がり、押してもサイドバーは閉じない。
    await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
    const sidebar = page.getByRole("complementary", { name: "ナビゲーション" });
    const sidebarWidth = async () => Math.round((await sidebar.boundingBox()).width);
    const startSidebar = await sidebarWidth();
    const sidebarEdge = page.getByRole("separator", { name: "サイドバーの幅を変更" });
    box = await sidebarEdge.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + 200, { steps: 5 });
    await page.mouse.up();
    await expect.poll(sidebarWidth).toBe(startSidebar + 60);
    await expect(sidebar).toBeVisible();

    // 起動し直しても、どちらの幅も保つ。
    await app.restart();
    page = app.window;
    await select(page, "root/work/spec");
    await expect
      .poll(async () =>
        Math.round(
          (await page.getByRole("complementary", { name: "属性", exact: true }).boundingBox()).width
        )
      )
      .toBe(startInspector + 30);
    await page.getByRole("button", { name: "サイドバーを表示", exact: true }).click();
    await expect
      .poll(async () =>
        Math.round(
          (await page.getByRole("complementary", { name: "ナビゲーション" }).boundingBox()).width
        )
      )
      .toBe(startSidebar + 60);
    // ダブルクリックで既定の幅に戻る。
    await page.getByRole("separator", { name: "サイドバーの幅を変更" }).dblclick();
    await expect
      .poll(async () =>
        Math.round(
          (await page.getByRole("complementary", { name: "ナビゲーション" }).boundingBox()).width
        )
      )
      .toBe(startSidebar);
  });
});

// Markdown の読み書き: コードブロックの行番号はコピーに入らず、番号のドラッグで行をまるごと
// 選べる。編集では行番号のドラッグで行を選び、Ctrl+ドラッグで矩形に選ぶ（前の選択は残らない）。
// プレビューのチェックは本文に書き戻る。
test("code line numbers select whole lines without being copied; the editor selects lines from the gutter and rectangles with Ctrl+drag and pastes them as a box; task checks are saved", async () => {
  const nodes = projectNodes().map((item) =>
    item.id === "spec"
      ? {
          ...item,
          body:
            "- [ ] todo\n\n" +
            "```js\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```\n\n" +
            "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n",
        }
      : item
  );
  await run(createWorkspace(nodes), async (app) => {
    const page = app.window;
    await select(page, "root/work/spec");
    await page.getByRole("button", { name: /^メモ表示モード：/ }).click();
    await page.getByRole("option", { name: "プレビュー", exact: true }).click();
    const preview = page.locator(".preview-mode .preview");

    // チェックは本文に書き戻る。
    await preview.locator('input[type="checkbox"]').click();
    await expect.poll(() => graphOf(app).nodes.spec.body).toContain("- [x] todo");

    // 行番号の 2 から 3 へドラッグすると、その 2 行をまるごと選ぶ（番号は入らない）。
    const numbers = preview.locator("pre .code-gutter > span");
    await expect(numbers).toHaveText(["1", "2", "3"]);
    // 番号の列とコードの行は同じ高さ（インラインコード用の詰めた行の高さが及ばない）。
    const heights = await preview.evaluate((element) => ({
      gutter: element.querySelector("pre .code-gutter").getBoundingClientRect().height,
      code: element.querySelector("pre code").getBoundingClientRect().height,
    }));
    expect(Math.abs(heights.gutter - heights.code)).toBeLessThan(1);
    const second = await numbers.nth(1).boundingBox();
    const third = await numbers.nth(2).boundingBox();
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
    await page.mouse.down();
    await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection().toString()))
      .toBe("const b = 2;\nconst c = 3;");

    // 番号の列からコードの終わりまでふつうにドラッグしても、番号はコピーに入らない。
    const code = await preview.locator("pre code").boundingBox();
    await page.mouse.move(second.x + 2, second.y + 2);
    await page.mouse.down();
    await page.mouse.move(code.x + code.width - 2, code.y + code.height - 2, { steps: 3 });
    await page.mouse.up();
    const dragged = await page.evaluate(() => window.getSelection().toString());
    expect(dragged).toContain("const c = 3;");
    expect(dragged).not.toMatch(/(^|\n)\d/);

    // 編集: 行番号のドラッグで行を選び、Ctrl+ドラッグで矩形に選ぶ。
    await preview.dblclick({ position: { x: 200, y: 10 } });
    const editor = page.locator(".cm-content");
    await expect(editor).toBeVisible();
    const selected = () =>
      page.evaluate(() => {
        const view = document.querySelector(".cm-content").cmTile.view;
        return view.state.selection.ranges.map((range) =>
          view.state.sliceDoc(range.from, range.to)
        );
      });
    const gutterLine = (number) =>
      page
        .locator(".cm-lineNumbers .cm-gutterElement")
        .filter({ hasText: new RegExp(`^${number}$`) });
    const four = await gutterLine(4).boundingBox();
    const five = await gutterLine(5).boundingBox();
    await page.mouse.move(four.x + four.width / 2, four.y + four.height / 2);
    await page.mouse.down();
    await page.mouse.move(five.x + five.width / 2, five.y + five.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(selected).toEqual(["const a = 1;\nconst b = 2;\n"]);

    // 9 行目の先頭から、12 行目の 3 文字目の右までを矩形に選ぶ。
    const corners = await page.evaluate(() => {
      const view = document.querySelector(".cm-content").cmTile.view;
      const doc = view.state.doc;
      const start = view.coordsAtPos(doc.line(9).from);
      const end = view.coordsAtPos(doc.line(12).from + 3);
      return { start, end };
    });
    const top = { x: corners.start.left - 1, y: (corners.start.top + corners.start.bottom) / 2 };
    const bottom = { x: corners.end.left + 1, y: (corners.end.top + corners.end.bottom) / 2 };
    await page.keyboard.down("Control");
    await page.mouse.move(top.x, top.y);
    await page.mouse.down();
    await page.mouse.move(bottom.x, bottom.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Control");
    await expect.poll(selected).toEqual(["| A", "| -", "| 1", "| 3"]);

    // 矩形でコピーしたものは、カーソルの桁から下の行へ矩形のまま貼る。短い行は空白で埋める。
    await page.keyboard.press("Control+c");
    await page.evaluate(() => {
      const view = document.querySelector(".cm-content").cmTile.view;
      view.dispatch({ selection: { anchor: view.state.doc.line(1).to } });
      view.focus();
    });
    await page.keyboard.press("Control+v");
    const lines = () =>
      page.evaluate(() =>
        document.querySelector(".cm-content").cmTile.view.state.doc.toString().split("\n")
      );
    await expect
      .poll(async () => (await lines()).slice(0, 4))
      .toEqual(["- [x] todo| A", "          | -", "```js     | 1", "const a = | 31;"]);

    // 編集中のコードブロックの行にも地が付く（``` の行を含めて 5 行）。
    await expect(page.locator(".cm-line.cm-code-block-line")).toHaveCount(5);
    // 貼った結果は本文に保存される。
    await expect.poll(() => graphOf(app).nodes.spec.body).toContain("- [x] todo| A\n");
  });
});
