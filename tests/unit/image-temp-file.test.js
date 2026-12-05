import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { describe, expect, test } from "vitest";

const require = createRequire(import.meta.url);
const { parseDataImage, writeDataImageToTemp } = require("../../electron/image-temp-file.js");

// 1x1 の透明な PNG。
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("本文に埋め込まれた画像を既定のプログラムで開くための一時ファイル", () => {
  test("ラスター画像の data URL だけを受け付ける", () => {
    expect(parseDataImage(PNG)).toMatchObject({ ext: "png" });
    expect(parseDataImage("data:image/jpeg;base64,/9j/4AAQ")).toMatchObject({ ext: "jpg" });
    expect(parseDataImage("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(parseDataImage("data:text/html;base64,PGgxPg==")).toBeNull();
    expect(parseDataImage("file:///etc/passwd")).toBeNull();
    expect(parseDataImage(undefined)).toBeNull();
  });

  test("同じ画像は同じファイルに書き出す（開くたびに増えない）", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tm-img-"));
    try {
      const first = await writeDataImageToTemp(PNG, root);
      const second = await writeDataImageToTemp(PNG, root);
      expect(first).toBe(second);
      expect(path.extname(first)).toBe(".png");
      expect(fs.readFileSync(first).subarray(1, 4).toString()).toBe("PNG");
      expect(await writeDataImageToTemp("data:image/svg+xml;base64,PHN2Zz4=", root)).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
