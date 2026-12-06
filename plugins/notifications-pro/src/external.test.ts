import { describe, expect, it } from "vitest";
import {
  EXTERNAL_BODY_MAX,
  EXTERNAL_LABEL_MAX,
  EXTERNAL_TITLE_MAX,
  isSafeInternalHref,
  sanitizeExternalText,
} from "./external";

describe("isSafeInternalHref", () => {
  it.each([
    "/plugins/taskboard/tasks/TB-1",
    "/plugins/tasks/tasks/task/NP-2",
    "/plugins/x/y?a=1#z",
  ])("accepts %s", (href) => {
    expect(isSafeInternalHref(href)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["other path", "/threads/thr_1"],
    ["root", "/"],
    ["no leading slash", "plugins/x"],
    ["scheme", "https://evil.example/plugins/x"],
    ["javascript scheme", "javascript:alert(1)"],
    ["protocol relative", "//evil.example/plugins/x"],
    ["double slash inside", "/plugins//evil.example"],
    ["backslash", "/plugins/x\\..\\evil"],
    ["dot-dot segment", "/plugins/../threads/thr_1"],
    ["newline", "/plugins/x\n/y"],
    ["tab", "/plugins/x\ty"],
    ["NUL", "/plugins/x\u0000"],
    ["C1 control", "/plugins/x\u0085y"],
    ["space", "/plugins/x y"],
    ["too long", "/plugins/" + "a".repeat(600)],
    ["prefix only", "/plugins"],
    ["upper-case prefix", "/Plugins/x"],
    ["encoded dot-dot", "/plugins/%2e%2e/threads/thr_1"],
    ["encoded dot-dot upper", "/plugins/%2E%2E/settings"],
    ["half-encoded dot-dot", "/plugins/.%2E/settings"],
    ["encoded slash", "/plugins/x%2Fy"],
    ["encoded slash lower", "/plugins/x%2fy"],
    ["encoded backslash", "/plugins/x%5Cy"],
    ["encoded control", "/plugins/x%0Ay"],
    ["encoded NUL", "/plugins/x%00"],
    ["encoded percent-dot", "/plugins/%252e%252e/x"],
    ["single dot segment", "/plugins/./x"],
  ])("rejects %s", (_name, href) => {
    expect(isSafeInternalHref(href)).toBe(false);
  });

  it("accepts a percent-encoded query value and a dot-dot only after ?", () => {
    expect(isSafeInternalHref("/plugins/x?next=%2Fa%2F..%2Fb")).toBe(true);
    expect(isSafeInternalHref("/plugins/x#..")).toBe(true);
  });

  it("rejects non-strings", () => {
    expect(isSafeInternalHref(undefined as unknown as string)).toBe(false);
    expect(isSafeInternalHref(42 as unknown as string)).toBe(false);
  });
});

describe("sanitizeExternalText", () => {
  it("trims and collapses whitespace including newlines and tabs", () => {
    expect(sanitizeExternalText("  a \n\n b\t c  ", 50)).toBe("a b c");
  });

  it("strips control characters", () => {
    expect(sanitizeExternalText("a\u0000b\u0007c\u0085d​e", 50)).toBe(
      "abcde",
    );
  });

  it("strips bidi override characters", () => {
    expect(sanitizeExternalText("ab‮cd⁦ef", 50)).toBe("abcdef");
  });

  it("removes markup tags but keeps their text and plain comparisons", () => {
    expect(
      sanitizeExternalText("<b>Task</b> <script>x()</script> a < b > c", 80),
    ).toBe("Task x() a < b > c");
  });

  it("removes html comments", () => {
    expect(sanitizeExternalText("a<!-- hidden -->b", 50)).toBe("ab");
  });

  it("truncates to the limit with an ellipsis inside the limit", () => {
    const out = sanitizeExternalText("x".repeat(100), 10);
    expect(out).toBe("xxxxxxxxx…");
    expect(out.length).toBe(10);
  });

  it("does not split a surrogate pair when truncating", () => {
    const out = sanitizeExternalText("😀".repeat(10), 5);
    expect([...out].length).toBeLessThanOrEqual(5);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it("does not rebuild markup from nested tags", () => {
    expect(sanitizeExternalText("<<b>img src=x onerror=1>", 80)).not.toContain(
      "<img",
    );
    expect(sanitizeExternalText("<<b>script>x</script>", 80)).not.toMatch(
      /<\/?script/,
    );
  });

  it("removes invisible characters before looking for tags", () => {
    expect(sanitizeExternalText("<\u200Bscript>x</script>", 80)).toBe("x");
    expect(sanitizeExternalText("<sc\u2060ript>x</script>", 80)).toBe("x");
  });

  it("strips a tag that spans a line break", () => {
    expect(sanitizeExternalText("<b\nclass=x>hi</b>", 80)).toBe("hi");
  });

  it("strips unicode tag characters and other hidden formatting", () => {
    expect(sanitizeExternalText("a\u{E0041}\u{E0042}b", 50)).toBe("ab");
    expect(sanitizeExternalText("a\u061Cb\u180Ec\uFE0Ed\u{E0100}e", 50)).toBe(
      "abcde",
    );
  });

  it("keeps emoji presentation, ZWJ and ZWNJ in legitimate text", () => {
    expect(sanitizeExternalText("\u2764\uFE0F ok", 50)).toBe("\u2764\uFE0F ok");
    expect(sanitizeExternalText("\u{1F468}\u200D\u{1F469}", 50)).toBe("\u{1F468}\u200D\u{1F469}");
    expect(sanitizeExternalText("\u0645\u06CC\u200C\u062E", 50)).toBe("\u0645\u06CC\u200C\u062E");
  });

  it("does not leave a lone surrogate when the raw input is cut", () => {
    const out = sanitizeExternalText("\u200B".repeat(959) + "\u{1F600}abc", 120);
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("stays fast and bounded on a huge input", () => {
    const started = Date.now();
    const out = sanitizeExternalText("<".repeat(2_000_000), 120);
    expect([...out].length).toBeLessThanOrEqual(120);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("returns an empty string for non-strings", () => {
    expect(sanitizeExternalText(undefined as unknown as string, 10)).toBe("");
  });

  it("exposes fixed limits", () => {
    expect(EXTERNAL_TITLE_MAX).toBe(120);
    expect(EXTERNAL_BODY_MAX).toBe(500);
    expect(EXTERNAL_LABEL_MAX).toBe(40);
  });
});
