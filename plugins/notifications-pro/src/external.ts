/**
 * Input rules for notifications recorded by other plugins (source "external").
 * Text from a foreign plugin is untrusted: it is cleaned and shortened on
 * entry, and `href` is limited to internal plugin routes.
 */

export const EXTERNAL_TITLE_MAX = 120;
export const EXTERNAL_BODY_MAX = 500;
export const EXTERNAL_LABEL_MAX = 40;
export const EXTERNAL_HREF_MAX = 512;

const HREF_PREFIX = "/plugins/";

/** C0, DEL and C1 controls, zero-width and bidi formatting characters. */
const INVISIBLE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/gu;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_TAG = /<\/?[A-Za-z][^<>]*>/g;

/** Internal BB route of a plugin: `/plugins/...`, no scheme, `//`, `..` or controls. */
export function isSafeInternalHref(href: unknown): href is string {
  if (typeof href !== "string") return false;
  if (href.length > EXTERNAL_HREF_MAX) return false;
  if (!href.startsWith(HREF_PREFIX) || href.length === HREF_PREFIX.length) {
    return false;
  }
  if (/[\u0000- \u007F-\u009F\\]/u.test(href)) return false;
  if (href.includes("//")) return false;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  if (path.split("/").some((segment) => segment === "..")) return false;
  return true;
}

/**
 * Plain single-line text: markup removed, controls dropped, whitespace
 * collapsed, cut to `max` characters (the last one is "…" when cut).
 */
export function sanitizeExternalText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(HTML_COMMENT, "")
    .replace(HTML_TAG, "")
    .replace(/[\t\n\r\u000B\u000C\u2028\u2029]+/g, " ")
    .replace(INVISIBLE, "")
    .replace(/\s+/gu, " ")
    .trim();
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("")}…`;
}
