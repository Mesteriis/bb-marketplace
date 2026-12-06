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
  ])("rejects %s", (_name, href) => {
    expect(isSafeInternalHref(href)).toBe(false);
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

  it("returns an empty string for non-strings", () => {
    expect(sanitizeExternalText(undefined as unknown as string, 10)).toBe("");
  });

  it("exposes fixed limits", () => {
    expect(EXTERNAL_TITLE_MAX).toBe(120);
    expect(EXTERNAL_BODY_MAX).toBe(500);
    expect(EXTERNAL_LABEL_MAX).toBe(40);
  });
});
