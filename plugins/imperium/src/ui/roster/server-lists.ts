// P4-15: the lists a refusal of P6A-10b carries. Parameters are scalars, so a list is a string with a JSON array; the
// owner signs exactly what is shown, so any other shape is not read at all.
import type { ErrorParams } from "../../core/application/result.ts";

export interface Grant {
  readonly contentHash: string;
  readonly widened: readonly string[];
}

const arrayOf = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

/** Non-empty strings in ascending order, so without repeats — the form the server writes; anything else is null. */
export function parseList(value: unknown): readonly string[] | null {
  const list = typeof value === "string" ? arrayOf(value) : null;
  if (!Array.isArray(list) || list.length === 0) return null;
  const sorted = list.every((one, at) => typeof one === "string" && one !== "" && (at === 0 || (list[at - 1] as string) < one));
  return sorted ? (list as string[]) : null;
}

/** What `grant_expand_required` asks the owner to confirm; null: it cannot be shown in full. */
export function grantOf(params: ErrorParams | undefined): Grant | null {
  const contentHash = params?.["content_hash"];
  const widened = parseList(params?.["widened_json"]);
  return typeof contentHash === "string" && contentHash !== "" && widened !== null ? { contentHash, widened } : null;
}
