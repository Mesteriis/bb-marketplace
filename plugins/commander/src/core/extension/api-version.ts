import type { ExtensionEntry } from "./manifest.ts";

export const COMMANDER_EXTENSION_API = 1;

const VERSION = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?)?)?$/i;
const COMPARATOR = /^(\^|~|>=|<=|>|<|=)?(\S+)$/;
const RANGE_PART = /^(?:0|[1-9]\d*|[xX*])$/;
const WILDCARD = /^[xX*]$/;

function parseVersion(value: string) {
  const match = VERSION.exec(value);
  if (!match) return null;

  const [, major, minor, patch, prerelease] = match;
  if (prerelease?.split(".").some((part) => /^0\d+$/.test(part))) return null;

  return { major: Number(major), minor: Number(minor ?? 0), patch: Number(patch ?? 0), full: patch !== undefined, prerelease };
}

export function isPackageVersion(value: string): boolean {
  return parseVersion(value)?.full === true;
}

function parseRangeVersion(value: string) {
  const exact = parseVersion(value);
  if (exact) return exact;

  const parts = value.split(".");
  if (parts.length > 3 || !parts.every((part) => RANGE_PART.test(part))) return null;
  const wildcard = parts.findIndex((part) => WILDCARD.test(part));
  if (wildcard < 0) return null;

  // A wildcard covers everything from its position onward.
  const [major, minor] = parts.slice(0, wildcard);
  return { major: major === undefined ? null : Number(major), minor: Number(minor ?? 0), patch: 0, prerelease: undefined };
}

function parseRange(range: string) {
  const comparators = [];
  for (const token of range.trim().split(/\s+/)) {
    const match = COMPARATOR.exec(token);
    if (!match) return null;
    const version = parseRangeVersion(match[2]);
    if (!version) return null;
    comparators.push({ operator: match[1], version });
  }
  return comparators;
}

export function isApiRange(range: string): boolean {
  return parseRange(range) !== null;
}

export function negotiateApi(
  range: string,
  offered: number = COMMANDER_EXTENSION_API,
): { ok: true; version: number } | { ok: false; reason: "incompatible" } {
  const comparators = parseRange(range);
  if (!Number.isSafeInteger(offered) || offered < 0 || !comparators) {
    return { ok: false, reason: "incompatible" };
  }

  // The host offers a stable major only, interpreted as major.0.0.
  const compatible = comparators.every(({ operator, version }) => {
    if (version.major === null) return operator !== ">" && operator !== "<";
    const order = offered - version.major || -version.minor || -version.patch || (version.prerelease ? 1 : 0);
    switch (operator) {
      case ">=": return order >= 0;
      case "<=": return order <= 0;
      case ">": return order > 0;
      case "<": return order < 0;
      // Every caret or tilde range ends at or below the next major.
      case "^":
      case "~": return order >= 0 && offered === version.major;
      default: return order === 0;
    }
  });

  return compatible ? { ok: true, version: offered } : { ok: false, reason: "incompatible" };
}

export function pickBinary(entry: ExtensionEntry, platform: string, arch: string): string | null {
  const target = `${platform}-${arch}`;
  return entry.kind === "native" && Object.hasOwn(entry.binaries, target) ? entry.binaries[target] : null;
}
