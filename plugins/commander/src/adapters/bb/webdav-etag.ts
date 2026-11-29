/**
 * ETags, in one place. RFC 9110 §8.8.3: entity-tag = [ weak ] opaque-tag, opaque-tag = DQUOTE *etagc DQUOTE,
 * etagc = %x21 / %x23-7E / obs-text. Only a STRONG tag proves bytes and only a strong tag goes into an `If` or `If-Match`; a weak
 * tag (`W/"…"`), an empty string, a text without quotes, or one with a stray quote, a space or a control character is never a
 * version. Every place that reads an ETag (a header, a PROPFIND property, the probe) goes through these functions.
 */
const OPAQUE = '"[\\u0021\\u0023-\\u007e\\u0080-\\u00ff]*"';
const STRONG_TAG = new RegExp(`^${OPAQUE}$`);
const WEAK_TAG = new RegExp(`^W/${OPAQUE}$`);
/** The longest ETag taken at all (the plan's `version` is bounded too). */
const TAG_MAX = 200;

export const isStrongTag = (tag: string | null | undefined): tag is string => typeof tag === "string" && tag.length <= TAG_MAX && STRONG_TAG.test(tag);
/** A well-formed weak tag: a change detector, never a proof. */
export const isWeakTag = (tag: string | null | undefined): tag is string => typeof tag === "string" && tag.length <= TAG_MAX && WEAK_TAG.test(tag);
/** A well-formed ETag of either strength. */
export const isEntityTag = (tag: string | null | undefined): tag is string => isStrongTag(tag) || isWeakTag(tag);

/** The strong tag an ETag header or property value carries, or null (absent, weak, empty, unquoted, malformed). */
export function strongTagOf(value: unknown): string | null {
  return typeof value === "string" && isStrongTag(value) ? value : null;
}
