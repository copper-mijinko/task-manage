#!/usr/bin/env node
/**
 * 配布版（Windows）に同梱する MinGit（Git for Windows の最小構成）を用意する。
 * `npm run dist` から呼ぶ。`vendor/mingit/` に展開し、electron-builder が
 * `resources/mingit/` へ入れる（`package.json` の build.extraResources）。
 *
 * - 版と SHA-256 を固定する（違うものは使わない）
 * - アプリのフォルダー（tm.cmd を置き、利用者が PATH に足す場所）には置かない。
 *   利用者の git と取り違えないように（`docs/history.md`）
 * - すでに同じ版があれば何もしない
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "2.47.1.2";
const URL =
  "https://github.com/git-for-windows/git/releases/download/v2.47.1.windows.2/MinGit-2.47.1.2-64-bit.zip";
const SHA256 = "5bafb35dfb249b89d726b37824eeb5022379f0e51f5fbf9c29f49bef57e85b42";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "vendor", "mingit");
const marker = path.join(target, ".task-manage-mingit");

if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === VERSION) {
  process.stdout.write(`MinGit ${VERSION}: 用意済み（${path.relative(root, target)}）\n`);
  process.exit(0);
}

const response = await fetch(URL);
if (!response.ok) throw new Error(`MinGit を取得できませんでした: ${response.status} ${URL}`);
const data = Buffer.from(await response.arrayBuffer());
const digest = createHash("sha256").update(data).digest("hex");
if (digest !== SHA256)
  throw new Error(`MinGit の SHA-256 が違います（${digest}）。取得したものは使いません`);

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
const zip = path.join(target, "..", `MinGit-${VERSION}.zip`);
fs.writeFileSync(zip, data);
// Windows 10 以降の tar（bsdtar）は zip を展開できる。Linux の tar（GNU tar）はできないので
// unzip を使う（リリースは ubuntu で作る）。
const [command, args] =
  process.platform === "win32"
    ? ["tar", ["-xf", zip, "-C", target]]
    : ["unzip", ["-q", "-o", zip, "-d", target]];
const result = spawnSync(command, args, { stdio: "inherit" });
fs.rmSync(zip, { force: true });
if (result.status !== 0)
  throw new Error(
    `MinGit を展開できませんでした（${command}${result.error ? `: ${result.error.message}` : ""}）`
  );
if (!fs.existsSync(path.join(target, "cmd", "git.exe")))
  throw new Error("展開した MinGit に cmd/git.exe がありません");
fs.writeFileSync(marker, `${VERSION}\n`);
process.stdout.write(`MinGit ${VERSION}: ${path.relative(root, target)} に展開しました\n`);
