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

/**
 * Hidden characters: C0, DEL and C1 controls, zero-width space, bidi marks,
 * variation selectors FE00-FE0E and Unicode "tag" characters (ZWJ, ZWNJ and
 * FE0F are kept on purpose: emoji and Persian text need them)
 * (used to smuggle text).
 */
const INVISIBLE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFE00-\uFE0E\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_TAG = /<\/?[A-Za-z][^<>]*>/g;
/** Raw input beyond this many times the limit is dropped before any regex runs. */
const RAW_INPUT_FACTOR = 8;

/**
 * Internal BB route of a plugin: `/plugins/...`, no scheme, `//`, `.`/`..`
 * segments (also percent-encoded), backslash, whitespace or control characters.
 */
export function isSafeInternalHref(href: unknown): href is string {
  if (typeof href !== "string") return false;
  if (href.length > EXTERNAL_HREF_MAX) return false;
  if (!href.startsWith(HREF_PREFIX) || href.length === HREF_PREFIX.length) {
    return false;
  }
  if (/[\u0000- \u007F-\u009F\\]/u.test(href)) return false;
  if (href.includes("//")) return false;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  // Encoded dots, slashes, backslashes and controls (and double encoding)
  // would be resolved by the browser into another route.
  if (/%(?:2e|2f|5c|25|[01][0-9a-f])/i.test(path)) return false;
  if (path.split("/").some((segment) => segment === "." || segment === "..")) {
    return false;
  }
  try {
    if (!new URL(href, "http://bb.invalid").pathname.startsWith(HREF_PREFIX)) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

/**
 * Plain single-line text: hidden characters and markup removed, whitespace
 * collapsed, cut to `max` characters (the last one is "…" when cut).
 * Hidden characters go first and tags are removed until none are left, so
 * markup cannot be put back together from the pieces.
 */
export function sanitizeExternalText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let text = value
    .slice(0, max * RAW_INPUT_FACTOR)
    .replace(/[\uD800-\uDBFF]$/, "")
    .replace(/[\t\n\r\u000B\u000C\u2028\u2029]+/g, " ")
    .replace(INVISIBLE, "");
  for (let pass = 0; pass < 32; pass += 1) {
    const next = text.replace(HTML_COMMENT, "").replace(HTML_TAG, "");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\s+/gu, " ").trim();
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("")}…`;
}
