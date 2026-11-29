// CLI（tm）: アプリが起動しているあいだの書く操作は、アプリに渡って画面にすぐ出て、
// 通知の「元に戻す」で戻せる。
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { createWorkspace, graphOf, historyDepth, nodesNamed, row, run } from "./support.js";

const exec = promisify(execFile);
const CLI = path.resolve("cli/tm.js");

/** アプリと同じ設定の置き場所で CLI を実行する。 */
async function tm(app, ...argv) {
  const env = { ...process.env, TASK_MANAGE_DATA_DIR: app.tempDir };
  try {
    const { stdout } = await exec(process.execPath, [CLI, ...argv], { env });
    return { code: 0, json: JSON.parse(stdout) };
  } catch (error) {
    return { code: error.code, error: JSON.parse(error.stderr).error };
  }
}

test("a CLI write while the app is running shows up at once, with a notice that can undo it", async () => {
  await run(createWorkspace(), async (app) => {
    const page = app.window;
    await expect(row(page, "root/work")).toBeVisible();

    // アプリは、画面を読み終えてから CLI の通り道を開く。
    await expect.poll(() => fs.existsSync(path.join(app.tempDir, "cli-endpoint.json"))).toBe(true);
    const found = await tm(app, "find", "Spec");
    expect(found.json.map((item) => item.id)).toEqual(["spec"]);

    const result = await tm(
      app,
      "add",
      "Review",
      "--to",
      "Work",
      "--actor",
      "Claude",
      "--reason",
      "from the notes"
    );
    expect(result.json).toMatchObject({ mode: "app", results: [{ op: "add", name: "Review" }] });
    const id = result.json.results[0].id;
    await expect(row(page, `root/work/${id}`)).toBeVisible();
    const notice = page.getByText("Claude が 1 件を整理しました（from the notes）");
    await expect(notice).toBeVisible();
    expect(historyDepth(app).undo).toBe(1);

    // 循環はアプリに渡る前に断る。
    const cycle = await tm(app, "link", "Work", "--to", "Spec");
    expect(cycle.code).toBe(5);
    expect(cycle.error.message).toContain("循環");

    await page.getByRole("button", { name: "元に戻す", exact: true }).first().click();
    await expect(row(page, `root/work/${id}`)).toHaveCount(0);
    await expect.poll(() => nodesNamed(app, "Review")).toHaveLength(0);
    expect(graphOf(app).nodes.work.parents).toEqual([{ id: "root", order: 0 }]);
  });
});
