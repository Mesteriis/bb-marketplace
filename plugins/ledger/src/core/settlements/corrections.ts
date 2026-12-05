// The register against its documents, and how to bring it back. Every stored move belongs to a `base`: the id of the
// move its document gives. A correction never rewrites a row: it reverses the base's current move (storno) and, when
// the document still gives one, posts the move as it is now under a new id of the same base.
import type { Move } from "./posting.ts";

export type StoredMove = Move & { base: string };
export type PlannedMove = StoredMove;

const compared = ["clientId", "contractId", "currency", "date", "kind", "invoiceId", "document", "minor", "reverses"] as const;
const same = (a: Move, b: Move) => compared.every(field => a[field] === b[field]);

/** Per base, in insertion order: its moves and the one in force (`null` once reversed by a correction). */
export function registerState(stored: readonly StoredMove[]) {
  const groups = new Map<string, StoredMove[]>();
  for (const move of stored) groups.set(move.base, [...groups.get(move.base) ?? [], move]);
  const state = new Map<string, { moves: StoredMove[]; current: StoredMove | null; generations: number }>();
  for (const [base, moves] of groups) {
    const ids = new Set(moves.map(move => move.id));
    // A correction's storno reverses a move of its own base; a void or an unlink reverses another base.
    const stornos = moves.filter(move => move.reverses !== null && ids.has(move.reverses));
    const cancelled = new Set(stornos.map(move => move.reverses));
    const live = moves.filter(move => !cancelled.has(move.id) && !stornos.includes(move));
    state.set(base, { moves, current: live.at(-1) ?? null, generations: stornos.length });
  }
  return state;
}

export type RegisterCheck = { ok: boolean; missing: string[]; extra: string[]; changed: string[]; negative: string[] };

/**
 * The integrity guard: documents give the moves `expected`; the register holds `stored`. Missing — a base never
 * posted; changed — its move in force differs or was reversed; extra — no document gives it any more; negative — an
 * invoice paid beyond its amount. It reports, it never repairs.
 */
export function checkRegister(stored: readonly StoredMove[], expected: readonly Move[]): RegisterCheck {
  const state = registerState(stored);
  const want = new Map(expected.map(move => [move.id, move]));
  const missing = [...want.keys()].filter(id => !state.has(id));
  const changed = [...want].filter(([id, move]) => {
    const entry = state.get(id);
    return entry !== undefined && (entry.current === null || !same(entry.current, move));
  }).map(([id]) => id);
  const extra = [...state].filter(([base, entry]) => !want.has(base) && entry.current !== null).map(([base]) => base);
  const rests = new Map<string, bigint>();
  for (const move of stored) if (move.invoiceId !== null) rests.set(move.invoiceId, (rests.get(move.invoiceId) ?? 0n) + BigInt(move.minor));
  const negative = [...rests].filter(([, rest]) => rest < 0n).map(([id]) => id).sort();
  return { ok: !missing.length && !changed.length && !extra.length && !negative.length, missing, extra, changed, negative };
}

export type CorrectionStep = { base: string; action: "post" | "storno" | "replace"; before: Move | null; after: Move | null };

/**
 * What brings the register back to its documents: missing moves posted, changed ones reversed and posted as they are
 * now, extra ones reversed. Reversals are dated `on` and name the correcting document; new moves keep their own date.
 */
export function correctionsOf(stored: readonly StoredMove[], expected: readonly Move[], on: string, document: string) {
  const state = registerState(stored);
  const steps: CorrectionStep[] = [];
  const moves: PlannedMove[] = [];
  const reverse = (base: string, current: StoredMove, generation: number): PlannedMove => ({ ...current,
    id: JSON.stringify(["fix", base, generation, "storno"]), base, date: on, document, minor: (-BigInt(current.minor)).toString(), reverses: current.id });
  for (const move of expected) {
    const entry = state.get(move.id);
    if (!entry) {
      steps.push({ base: move.id, action: "post", before: null, after: move });
      moves.push({ ...move, base: move.id });
      continue;
    }
    if (entry.current && same(entry.current, move)) continue;
    const generation = entry.generations + 1;
    if (entry.current) moves.push(reverse(move.id, entry.current, generation));
    moves.push({ ...move, id: JSON.stringify(["fix", move.id, generation]), base: move.id });
    steps.push({ base: move.id, action: entry.current ? "replace" : "post", before: entry.current, after: move });
  }
  const want = new Set(expected.map(move => move.id));
  for (const [base, entry] of state) {
    if (want.has(base) || !entry.current) continue;
    moves.push(reverse(base, entry.current, entry.generations + 1));
    steps.push({ base, action: "storno", before: entry.current, after: null });
  }
  return { steps, moves };
}
