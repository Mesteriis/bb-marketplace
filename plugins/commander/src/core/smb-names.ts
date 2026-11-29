import { CommanderError, type ErrorReason } from "./errors.ts";
import type { NameSegment } from "./path.ts";
import type { SmbSegment } from "./wire/smb-protocol.ts";

/**
 * SMB names are UTF-16 and may hold a lone surrogate, which no JS string can carry through the helper's `&str`. A listing
 * keeps the units exactly (as a `{b}` name holding the WTF-8 bytes); an operation on such a name is refused
 * (unsupported/name_not_representable) before any request: the crate opens names through text only (ADR 0003 §2, decision of 2026-11-29).
 */
const refusal = () =>
  new CommanderError("unsupported", "The name cannot be used for this operation", false, "name_not_representable" as ErrorReason);

export function wtf8FromUnits(units: readonly number[]): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < units.length; i++) {
    let code = units[i] as number;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < units.length) {
      const next = units[i + 1] as number;
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(out);
}

/** UTF-16 units of WTF-8 bytes, or null when the bytes are not WTF-8 (a lone surrogate is allowed, a surrogate pair split in two is not). */
export function unitsFromWtf8(bytes: Uint8Array): number[] | null {
  const units: number[] = [];
  let lastWasHigh = false;
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i] as number;
    const need = lead < 0x80 ? 0 : lead >= 0xc2 && lead <= 0xdf ? 1 : lead >= 0xe0 && lead <= 0xef ? 2 : lead >= 0xf0 && lead <= 0xf4 ? 3 : -1;
    if (need < 0 || i + need >= bytes.length) return null;
    let code = need === 0 ? lead : need === 1 ? lead & 0x1f : need === 2 ? lead & 0x0f : lead & 0x07;
    for (let k = 1; k <= need; k++) {
      const cont = bytes[i + k] as number;
      if ((cont & 0xc0) !== 0x80) return null;
      code = (code << 6) | (cont & 0x3f);
    }
    if ((need === 2 && code < 0x800) || (need === 3 && (code < 0x10000 || code > 0x10ffff))) return null;
    if (code >= 0xd800 && code <= 0xdfff) {
      // WTF-8 allows a lone surrogate, never a high one directly followed by a low one.
      if (code >= 0xdc00 && lastWasHigh) return null;
      lastWasHigh = code <= 0xdbff;
      units.push(code);
    } else {
      lastWasHigh = false;
      if (code >= 0x10000) units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff));
      else units.push(code);
    }
    i += need + 1;
  }
  return units;
}

function hasLoneSurrogate(units: readonly number[]): boolean {
  for (let i = 0; i < units.length; i++) {
    const code = units[i] as number;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = units[i + 1];
      if (next !== undefined && next >= 0xdc00 && next <= 0xdfff) i++;
      else return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

/** A path segment for the helper. Bytes that are not WTF-8 cannot be an SMB name at all. */
export function segmentToWire(segment: NameSegment): SmbSegment {
  if ("t" in segment) return { s: segment.t };
  const units = unitsFromWtf8(Uint8Array.from(atob(segment.b), (c) => c.charCodeAt(0)));
  if (units === null) throw refusal();
  return { u: units };
}

/** A listed name: text when the units are well formed, the WTF-8 bytes (a `{b}` name) when they hold a lone surrogate. */
export function segmentFromWire(segment: SmbSegment): NameSegment {
  if ("s" in segment) return { t: segment.s };
  if (!hasLoneSurrogate(segment.u)) return { t: String.fromCharCode(...segment.u) };
  return { b: btoa(String.fromCharCode(...wtf8FromUnits(segment.u))) };
}

/** True when an operation on this path would need a name the crate cannot open. */
export function pathNeedsLoneSurrogate(segments: readonly SmbSegment[]): boolean {
  return segments.some((segment) => "u" in segment && hasLoneSurrogate(segment.u));
}
