/**
 * 本文に落としたファイルを添付にしたとき、本文に書く Markdown。
 * 画像は本文の中に見えるよう `![…](…)`、ほかは押すと開けるリンク `[名前](…)` にする。
 */

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export function isImageFileName(name: string): boolean {
  return IMAGE_EXTENSIONS.test(name.trim());
}

/** リンクの文字の中で意味を持つ記号（[ ] \）を逃がす。 */
function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, (ch) => `\\${ch}`);
}

/** 空白や括弧を含む場所は `<…>` で囲む（CommonMark のリンク先の書き方）。 */
function linkDestination(path: string): string {
  return /[\s()<>]/.test(path) ? `<${path.replace(/[<>]/g, encodeURIComponent)}>` : path;
}

export function attachmentMarkdown(name: string, relativePath: string): string {
  const destination = linkDestination(relativePath);
  if (isImageFileName(name)) {
    const alt = escapeLinkText(name.replace(/\.[^.]+$/, "").trim());
    return `![${alt}](${destination})`;
  }
  return `[${escapeLinkText(name)}](${destination})`;
}

/** 本文の中の相対リンク（ノードのフォルダーのファイル）か。外部の URL・ページ内リンクは除く。 */
export function isNodeAssetHref(href: string): boolean {
  const value = href.trim();
  if (!value || value.startsWith("#")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (value.startsWith("//") || value.startsWith("/")) return false;
  return true;
}

/** marked がリンク先を % で書き直すので、開くときは元のファイル名に戻す。 */
export function decodeAssetHref(href: string): string {
  try {
    return decodeURI(href.trim());
  } catch {
    return href.trim();
  }
}
