import { scanText } from "./scan.ts";
import { clusters, cutView, textView, type Span } from "./value-ref.ts";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodedToken(text: string): string {
  const clean = text.replace(/=+$/, "").replaceAll("-", "+").replaceAll("_", "/");
  if (clean.length % 4 === 1 || (clean.length !== text.length && text.length % 4 !== 0)) return "";
  let buffer = 0;
  let bits = 0;
  let decoded = "";
  for (const char of clean) {
    buffer = (buffer << 6) | ALPHABET.indexOf(char);
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    decoded += String.fromCharCode((buffer >> bits) & 255);
  }
  return decoded;
}

const LINE_GAP = /(?:\r\n|[\r\n\u2028\u2029])[ \t]*/gu;
const BASE64 = /^[A-Za-z0-9+/_-]{17,}={0,2}$/u;

function hasEncodedSecret(text: string): boolean {
  if (!BASE64.test(text)) return false;
  const decoded = decodedToken(text);
  return scanText(decoded).length !== 0 || scanText(decoded.replace(LINE_GAP, "")).length !== 0;
}

function urlSegment(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function encodedSpans(text: string): Span[] {
  const urls = [...text.matchAll(/https?:\/\/[^\s"'<>]+/gu)];
  const spans: Span[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{17,}={0,2}/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    if (urls.some(url => url.index < end && url.index + url[0].length > start)) continue;
    if (hasEncodedSecret(match[0])) spans.push({ start, end });
  }
  for (const url of urls) {
    const path = /^(https?:\/\/[^/?#]+)([^?#]*)/u.exec(url[0]);
    if (path === null) continue;
    const offset = url.index + path[1]!.length;
    for (const segment of path[2]!.matchAll(/[^/]+/gu)) {
      if (!hasEncodedSecret(urlSegment(segment[0]))) continue;
      const start = offset + segment.index;
      spans.push({ start, end: start + segment[0].length });
    }
  }
  return spans;
}

const recognized = (text: string): Span[] => [...scanText(text), ...encodedSpans(text)];

/** Склейка помогает найти разрыв внутри значения. Уже найденное значение не может захватить соседнюю строку. */
export function maskSpans(text: string): Span[] {
  const direct = recognized(text);
  const joined = cutView(textView(text), LINE_GAP);
  if (joined === null) return clusters(direct).map(({ start, end }) => ({ start, end }));
  const gaps = [...text.matchAll(LINE_GAP)];
  const repaired = recognized(joined.text).flatMap(found => {
    const span = joined.source(found.start, found.end);
    const cuts = gaps.filter(gap => gap.index > span.start && gap.index < span.end);
    const first = cuts[0];
    if (first === undefined || direct.some(hit => hit.start < first.index && hit.end > span.start && hit.end <= first.index)) return [];
    // После первого достаточного фрагмента остальной код не относится к значению.
    const end = cuts.slice(1).find(gap => recognized(text.slice(span.start, gap.index).replace(LINE_GAP, "")).length !== 0)?.index ?? span.end;
    return [{ start: span.start, end }];
  });
  return clusters([...direct, ...repaired]).map(({ start, end }) => ({ start, end }));
}
