const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/**
 * 本文に埋め込まれた画像（data URL）を、OS の既定のプログラムで開けるよう一時ファイルに
 * 書き出す。受け付けるのはラスター画像（png / jpeg / gif / webp）の base64 だけ。
 * 同じ画像は同じ名前（中身のハッシュ）になるので、何度開いてもファイルは増えない。
 */
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,([a-z0-9+/=\s]+)$/i;
const EXTENSION = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp" };

/** data URL なら `{ ext, bytes }`、受け付けない形なら null。 */
function parseDataImage(src) {
  if (typeof src !== "string") return null;
  const match = DATA_IMAGE.exec(src);
  if (!match) return null;
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (bytes.length === 0) return null;
  return { ext: EXTENSION[match[1].toLowerCase()], bytes };
}

/** 書き出したファイルのパス。受け付けない data URL なら null。 */
async function writeDataImageToTemp(src, tempRoot) {
  const image = parseDataImage(src);
  if (!image) return null;
  const dir = path.join(tempRoot, "task-manage-images");
  await fs.promises.mkdir(dir, { recursive: true });
  const hash = crypto.createHash("sha256").update(image.bytes).digest("hex").slice(0, 16);
  const filePath = path.join(dir, `image-${hash}.${image.ext}`);
  await fs.promises.writeFile(filePath, image.bytes);
  return filePath;
}

module.exports = { parseDataImage, writeDataImageToTemp };
