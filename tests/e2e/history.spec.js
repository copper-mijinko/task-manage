// 変更の履歴（段階 20）: 誰が何を変えたかが文で並び、ある変更の前に戻せる。
// 戻したことも「画面」の変更として残り、ノードの詳細にも最近の変更が出る。
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { createWorkspace, graphOf, row, run, select } from "./support.js";

const exec = promisify(execFile);
const CLI = path.resolve("cli/tm.js");

async function tm(app, ...argv) {
  const env = { ...process.env, TASK_MANAGE_DATA_DIR: app.tempDir };
  const { stdout } = await exec(process.execPath, [CLI, ...argv], { env });
  return JSON.parse(stdout);
}

test("the change history reads as sentences and can go back to before a change", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await expect(row(page, "root/work")).toBeVisible();
    await expect.poll(() => fs.existsSync(path.join(app.tempDir, "cli-endpoint.json"))).toBe(true);

    await tm(
      app,
      "set",
      "Spec",
      "--status",
      "in progress",
      "--actor",
      "Claude",
      "--reason",
      "Start the spec"
    );
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("In Progress");

    // ヘッダーの「履歴」で開く。AI の変更は付けた件名と、ノードごとの文で読める。
    await page.getByRole("button", { name: "変更の履歴", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "変更の履歴" });
    await expect(panel).toBeVisible();
    const entry = panel.locator("[data-history-entry]").filter({ hasText: "Start the spec" });
    await expect(entry).toContainText("Claude");
    await expect(entry).toContainText("Specのステータスを 未着手 → 進行中 に");
    await expect(panel.locator("[data-history-entry]").last()).toContainText("履歴をとり始めた");

    // 誰がで絞る・探す。
    await panel.getByRole("combobox", { name: "誰が" }).selectOption({ label: "Claude" });
    await expect(panel.locator("[data-history-entry]")).toHaveCount(1);
    await panel.getByRole("combobox", { name: "誰が" }).selectOption({ index: 0 });
    await panel.getByRole("searchbox", { name: "履歴を探す" }).fill("nothing-like-this");
    await expect(panel.getByText("当てはまる変更はありません")).toBeVisible();
    // 0 件のまま条件を変えても「読み込んでいます…」に戻らない（ちらつかない）。
    await panel.evaluate((element) => {
      const feed = /** @type {HTMLElement} */ (element.querySelector(".Feed"));
      const seen = { loading: false, busy: false };
      /** @type {any} */ (window).__historySeen = seen;
      new MutationObserver(() => {
        if (feed.getAttribute("aria-busy") === "true") seen.busy = true;
        if (feed.textContent?.includes("読み込んでいます")) seen.loading = true;
      }).observe(feed, { attributes: true, childList: true, subtree: true, characterData: true });
    });
    await panel.getByRole("searchbox", { name: "履歴を探す" }).fill("nothing-like-this-either");
    await expect
      .poll(() =>
        panel.evaluate(
          (element) =>
            /** @type {any} */ (window).__historySeen.busy &&
            element.querySelector(".Feed")?.getAttribute("aria-busy") === "false"
        )
      )
      .toBe(true);
    await expect(panel.getByText("当てはまる変更はありません")).toBeVisible();
    expect(await panel.evaluate(() => /** @type {any} */ (window).__historySeen.loading)).toBe(
      false
    );
    await panel.getByRole("searchbox", { name: "履歴を探す" }).fill("");

    // この変更の前に戻す: いまから何が変わるかを見てから確かめる。
    await entry.getByRole("button", { name: "この変更の操作" }).click();
    await page.getByRole("menuitem", { name: "この変更の前に戻す…" }).click();
    const confirm = page.getByRole("dialog", { name: /の前に戻す$/ });
    await expect(confirm).toContainText("Specのステータスが戻る");
    await confirm.getByRole("button", { name: "1 か所を戻す" }).click();
    await expect.poll(() => graphOf(app).nodes.spec.status).toBe("Open");
    await expect(page.getByText(/の前に戻しました（1 か所）/)).toBeVisible();

    // 戻したことも「画面」の変更として、いちばん上に残る。
    const top = panel.locator("[data-history-entry]").first();
    await expect(top).toContainText("画面");
    await expect(top).toContainText("Specのステータスを 進行中 → 未着手 に");

    // Esc で閉じ、ノードの詳細の「履歴」にも出る。
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await select(page, "root/work/spec");
    const recent = page.getByRole("region", { name: "履歴" });
    await expect(recent).toContainText("Claude");
    await expect(recent).toContainText("ステータスを 未着手 → 進行中 に");
    await recent.getByRole("button", { name: /すべて見る|変更の履歴を開く/ }).click();
    await expect(panel.getByRole("group", { name: "絞り込んでいるノード" })).toContainText(
      "「Spec」"
    );
  });
});
