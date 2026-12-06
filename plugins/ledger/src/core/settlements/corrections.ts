// The register against its documents, and how to bring it back. Every stored move belongs to a `base`: the id of the
// move its document gives. A correction never rewrites a row: it reverses the base's current move (storno) and, when
// the document still gives one, posts the move as it is now under a new id of the same base.
import type { Move } from "./posting.ts";

export type StoredMove = Move & { base: string };
export type PlannedMove = StoredMove;

const compared = ["clientId", "contractId", "currency", "date", "kind", "invoiceId", "document", "minor", "reverses"] as const;
const same = (a: Move, b: Move) => compared.every(field => a[field] === b[field]);

function generationOf(id: string) {
  if (!id.startsWith('["fix",')) return 0;
  const parsed: unknown = JSON.parse(id);
  return Array.isArray(parsed) && typeof parsed[2] === "number" ? parsed[2] : 0;
}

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
    // The highest generation used so far: a correction takes the next one, so its ids never repeat.
    const generations = Math.max(0, ...moves.map(move => generationOf(move.id)));
    state.set(base, { moves, current: live.at(-1) ?? null, generations });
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
/** Documents that stopped giving moves on purpose (an unlinked payment): their reversal carries their date and id. */
export type Retired = ReadonlyMap<string, { id: string; on: string }>;

const invoiceLayer = (move: Move) => move.kind === "invoice" || move.kind === "void" || move.kind === "rectification";

/**
 * What brings the register back to its documents: missing moves posted, changed ones reversed and posted as they are
 * now, extra ones reversed. Reversals are dated `on` and name the correcting document — or, for an unlinked payment,
 * its unlink's date and id; new moves keep their own date. `only` limits the steps (automatic posting).
 */
export function correctionsOf(stored: readonly StoredMove[], expected: readonly Move[], on: string, document: string,
  retired: Retired = new Map(), only: (base: string, move: Move) => boolean = () => true, dates: ReadonlyMap<string, string> = new Map()) {
  const state = registerState(stored);
  const steps: CorrectionStep[] = [];
  const moves: PlannedMove[] = [];
  const reverse = (base: string, current: StoredMove, generation: number): PlannedMove => {
    const retire = retired.get(current.document);
    const moved = dates.get(current.document);
    return { ...current, id: JSON.stringify(["fix", base, generation, "storno"]), base,
      date: retire ? later(retire.on, current.date) : moved ? later(moved, current.date) : on,
      document: retire ? retire.id : document, minor: (-BigInt(current.minor)).toString(), reverses: current.id };
  };
  for (const move of expected) {
    const entry = state.get(move.id);
    if (!entry) {
      if (!only(move.id, move)) continue;
      steps.push({ base: move.id, action: "post", before: null, after: move });
      moves.push({ ...move, base: move.id });
      continue;
    }
    if (entry.current && same(entry.current, move)) continue;
    if (!only(move.id, move)) continue;
    const generation = entry.generations + 1;
    if (entry.current) moves.push(reverse(move.id, entry.current, generation));
    moves.push({ ...move, id: JSON.stringify(["fix", move.id, generation]), base: move.id });
    steps.push({ base: move.id, action: entry.current ? "replace" : "post", before: entry.current, after: move });
  }
  const want = new Set(expected.map(move => move.id));
  for (const [base, entry] of state) {
    if (want.has(base) || !entry.current || !only(base, entry.current)) continue;
    moves.push(reverse(base, entry.current, entry.generations + 1));
    steps.push({ base, action: "storno", before: entry.current, after: null });
  }
  return { steps, moves };
}

const later = (a: string, b: string) => a > b ? a : b;

/**
 * What posting writes by itself: missing moves, reversals of unlinked payments, and the payments' new distribution (a
 * replaced or voided invoice hands its payments over, an excess becomes the advance). A changed invoice (moved to
 * another contract, its amount changed) waits for the owner's correction, and the payments touching it with it.
 */
export function postingOf(stored: readonly StoredMove[], expected: readonly Move[], on: string, retired: Retired = new Map(),
  overbooked: ReadonlySet<string> = new Set()) {
  const state = registerState(stored);
  const want = new Map(expected.map(move => [move.id, move]));
  // Invoices whose own moves no longer agree with their document: they and every payment touching them wait.
  // Explicit words above an invoice's amount (`movesOf().overbooked`) are not resolved by the automatic order either.
  const dirty = new Set<string>(overbooked);
  for (const [base, entry] of state) {
    const target = want.get(base);
    if (entry.current && invoiceLayer(entry.current) && !(target && same(entry.current, target))) dirty.add(entry.current.invoiceId!);
    if (target && invoiceLayer(target) && entry.current === null) dirty.add(target.invoiceId!);
  }
  const touching = [...expected, ...[...state.values()].flatMap(entry => entry.current ? [entry.current] : [])];
  const blocked = new Set<string>();
  for (const move of touching) if (move.invoiceId !== null && dirty.has(move.invoiceId)) blocked.add(move.document);
  // An invoice a waiting payment stands on (now or after the correction) waits with it: no other payment or offset is
  // moved onto it and its void is not posted — the distribution counted on the waiting share, so posting the rest alone
  // could pay the invoice beyond its amount. Until nothing more joins.
  const standing = new Set<string>(dirty);
  for (let grown = true; grown;) {
    grown = false;
    for (const move of touching) {
      if (move.invoiceId === null || invoiceLayer(move)) continue;
      if (blocked.has(move.document) && !standing.has(move.invoiceId)) {
        standing.add(move.invoiceId);
        grown = true;
      }
      if (standing.has(move.invoiceId) && !blocked.has(move.document)) {
        blocked.add(move.document);
        grown = true;
      }
    }
  }
  // A payment handed over to another invoice is reversed where it was on the date it moved (its new moves' date).
  const dates = new Map<string, string>();
  for (const move of expected) {
    const entry = state.get(move.id);
    if (entry?.current && same(entry.current, move)) continue;
    dates.set(move.document, later(move.date, dates.get(move.document) ?? ""));
  }
  return correctionsOf(stored, expected, on, JSON.stringify(["reallocation", on]), retired, (base, move) => {
    const current = state.get(base)?.current;
    if (current && retired.has(current.document) && !want.has(base)) return true;
    // A new invoice move posts unless its invoice waits; an invoice's changed move always waits for the owner.
    if (invoiceLayer(move) || (current && invoiceLayer(current))) {
      return !current && !dirty.has(move.invoiceId!) && !(move.kind === "void" && standing.has(move.invoiceId!));
    }
    return !blocked.has(move.document) && !(current && blocked.has(current.document));
  }, dates);
}
