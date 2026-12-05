// Direction controls in text (Trojan Source, CVE-2021-42574). Shared by the commit check and the diff risks. No I/O.
// Adapted from lib/hidden-bidi.ts of bb-plugin-code-review-workspace (MIT); see THIRD_PARTY_NOTICES.md.

/**
 * Whether a UTF-16 code unit is a direction control: the embeddings and overrides U+202A–U+202E and the isolates U+2066–U+2069
 * (what GitHub warns of), plus the Arabic letter mark U+061C and the direction marks U+200E and U+200F (an extension, see CONTRACTS.md).
 */
export const isBidiControl = (code: number) => (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0x061c || code === 0x200e || code === 0x200f;

/** The index of the first direction control in `text`, or -1. One linear pass, no pattern: a line of any length costs its length. */
export function bidiIndex(text: string): number {
  for (let i = 0; i < text.length; i++) if (isBidiControl(text.charCodeAt(i))) return i;
  return -1;
}
