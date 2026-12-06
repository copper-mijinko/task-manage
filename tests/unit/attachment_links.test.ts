import { describe, expect, it } from "vitest";
import {
  attachmentMarkdown,
  decodeAssetHref,
  isImageFileName,
  isNodeAssetHref,
} from "@features/memos/utils/attachment_links";

describe("attachment_links", () => {
  it("画像は本文に見える形、ほかはリンクにする", () => {
    expect(attachmentMarkdown("図面.PNG", "assets/zumen.png")).toBe("![図面](assets/zumen.png)");
    expect(attachmentMarkdown("見積.pdf", "assets/mitsumori.pdf")).toBe(
      "[見積.pdf](assets/mitsumori.pdf)"
    );
  });

  it("名前の [ ] と、場所の空白・括弧を壊さない", () => {
    expect(attachmentMarkdown("a[1].txt", "assets/a b (1).txt")).toBe(
      "[a\\[1\\].txt](<assets/a b (1).txt>)"
    );
  });

  it("画像の拡張子を見分ける", () => {
    expect(isImageFileName("x.jpeg")).toBe(true);
    expect(isImageFileName("x.webp")).toBe(true);
    expect(isImageFileName("x.docx")).toBe(false);
  });

  it("相対リンクだけをノードのファイルとして扱う", () => {
    expect(isNodeAssetHref("assets/a.pdf")).toBe(true);
    expect(isNodeAssetHref("https://example.com")).toBe(false);
    expect(isNodeAssetHref("mailto:a@b")).toBe(false);
    expect(isNodeAssetHref("#見出し")).toBe(false);
    expect(isNodeAssetHref("/etc/passwd")).toBe(false);
    expect(isNodeAssetHref("//host/x")).toBe(false);
    expect(isNodeAssetHref("")).toBe(false);
  });

  it("% で書き直されたリンク先を元に戻す", () => {
    expect(decodeAssetHref("assets/%E8%A6%8B%E7%A9%8D.pdf")).toBe("assets/見積.pdf");
    expect(decodeAssetHref("assets/%E0%A4%A.pdf")).toBe("assets/%E0%A4%A.pdf");
  });
});
