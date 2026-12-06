// What paid Spain's taxes: one distribution of every tax payment over every tax obligation at once (models 130, 303 and
// 100, every period in view, accrued and overdue alike). The budget of any month, the forecast and «Обзор» read the same
// result and only pick rows from it. Nothing is greedy: a payment that could belong to more than one obligation, or an
// obligation more than one payment could pay, is tied to none — those obligations «требуют сверки» with their candidates,
// neither paid nor a debt, until the owner says which.
import { euro } from "../spain-tax/text.ts";
import { addDays, daysBetween } from "../subscriptions/dates.ts";

/**
 * One deadline of an obligation: its window opens on `opensOn` (any tax debit from then to 10 days after `dueOn` may have
 * paid it), the money is due by `dueOn`; its exact amount may come from `earliest` (the campaign of model 100 opens in April).
 */
export type Instalment = { opensOn: string; dueOn: string; minor: string; earliest?: string };
/**
 * A tax to pay, EUR only. 130 and 303 — one quarter, one instalment; 100 — one return of a year with its two instalments
 * (60 % by 30 June, 40 % by 5 November): a payment of the whole return pays the one obligation.
 */
export type TaxObligation = {
  key: string; model: "130" | "303" | "100"; year: number; quarter: number | null;
  /** The sum is the filed result: what is left after the archive is a debt, not an unknown. */
  filed: boolean;
  instalments: readonly Instalment[];
};
/** A payment of the AEAT archive: it pays the obligation of its model and period; `bank` — the bank operation it is. */
export type ArchiveTaxPayment = {
  id: string; model: string; year: number; quarter: number | null; paidOn: string; minor: string;
  bank: { account: string; operationId: string } | null;
};
/** A bank «Pago de impuestos» in EUR, its amount positive. */
export type BankTaxDebit = { account: string; id: string; date: string; minor: string };
/** The owner's word on an obligation: these debits paid it, or it was paid otherwise, or it is not paid. */
export type TaxLink = { obligation: string } & ({ debits: readonly { account: string; id: string }[] } | { mark: "paid_elsewhere" | "unpaid" });

export type SettlementSource = { kind: "archive" | "owner" | "auto" | "elsewhere"; id: string; date: string | null; minor: string };
export type SettledObligation = {
  key: string; totalMinor: string; paidMinor: string; leftMinor: string;
  /** `open` — not paid and nothing could have paid it: a debt by its deadline; `review` — «требует сверки». */
  status: "paid" | "open" | "review";
  sources: SettlementSource[];
  /** Bank debits that may have paid it (review only). */
  candidates: BankTaxDebit[];
  /** Why it waits for the owner (review only). */
  reason: string | null;
  owner: "debits" | "paid_elsewhere" | "unpaid" | null;
};
export type TaxSettlement = {
  obligations: SettledObligation[];
  /** What an archive payment left over all the obligations of its model and period (review 7 of the K1 audit): shown, never lost. */
  overpaid: { payment: string; minor: string }[];
  /** Each bank debit and the obligation it paid (`twin` — it is an archive payment's own operation); absent — none. */
  debits: { account: string; id: string; obligation: string | null; twin: boolean }[];
};

/** A debit and an archive payment this close and of one amount are one payment. */
export const twinDays = 10;
/** Bank days after the deadline still inside its window. */
export const lateDays = 10;
/** A payment after the window may be a late payment of an obligation for this long. */
export const lateHorizonDays = 366;

const debitKey = (row: { account: string; id: string }) => `${row.account}\u0000${row.id}`;
const byDebit = (a: BankTaxDebit, b: BankTaxDebit) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id);
const total = (obligation: TaxObligation) => obligation.instalments.reduce((sum, row) => sum + BigInt(row.minor), 0n);

/** An exact amount an obligation may be paid with, and the days it is paid in its window. */
type Slot = { obligation: string; minor: bigint; opensOn: string; dueOn: string };
const slotOf = (obligation: string, minor: bigint, item: Instalment): Slot => ({ obligation, minor, opensOn: item.earliest ?? item.opensOn, dueOn: item.dueOn });

/**
 * The distribution, in this order:
 * (a) the AEAT archive: a payment of a model and period pays its obligation, up to its amount; the bank operation linked to
 *     it, or else one of the same amount within 10 days, is that same payment, never a second one;
 * (b) the owner's links: the debits he chose pay that obligation (each up to its amount), «оплачено иначе» pays it,
 *     «не оплачено» leaves it a debt with no candidates;
 * (c) automatically, only a match unique on both sides: a debit whose amount is exactly what one obligation (or one of
 *     the instalments of model 100) asks inside its window, and that obligation has exactly that one debit; or, failing a
 *     single debit, the one set of debits in its window that only it could take and that sums exactly.
 * Anything else that could have paid an obligation — a debit in its window of another amount, an exact one after the window,
 * one that fits two obligations — makes it «требует сверки» with those debits as candidates. An obligation paid in part
 * on Ledger's estimate (not a filed result) «требует сверки» too: the filed sum is unknown. The result does not depend on
 * the order of the input.
 */
export function settleTaxObligations(input: {
  obligations: readonly TaxObligation[]; archive: readonly ArchiveTaxPayment[]; bank: readonly BankTaxDebit[]; links: readonly TaxLink[];
}): TaxSettlement {
  const obligations = [...input.obligations].sort((a, b) => a.instalments[0].dueOn.localeCompare(b.instalments[0].dueOn) || a.key.localeCompare(b.key));
  const bank = [...input.bank].sort(byDebit);
  const paid = new Map(obligations.map(row => [row.key, 0n]));
  const sources = new Map(obligations.map(row => [row.key, [] as SettlementSource[]]));
  const used = new Map<string, { obligation: string | null; twin: boolean }>();
  const left = (row: TaxObligation) => total(row) - paid.get(row.key)!;
  const pay = (row: TaxObligation, source: Omit<SettlementSource, "minor">, minor: bigint) => {
    const part = minor < left(row) ? minor : left(row);
    paid.set(row.key, paid.get(row.key)! + part);
    sources.get(row.key)!.push({ ...source, minor: part.toString() });
  };

  // (a) The archive, payments in order of day and id; the 100 of a year is one obligation.
  const archive = [...input.archive].sort((a, b) => a.paidOn.localeCompare(b.paidOn) || a.id.localeCompare(b.id));
  const debitsByKey = new Map(bank.map(row => [debitKey(row), row]));
  // A period may have more than one obligation of its model (its 303 and rectificativas of it, review 6–7 of the K1 audit):
  // the payment pays the one with exactly its amount left, else each of them in order until its sum is spent; what is left
  // over all of them is an overpayment, said, never lost.
  const overpaid: TaxSettlement["overpaid"] = [];
  const chosenFor = new Map<string, string | null>();
  for (const payment of archive) {
    const same = obligations.filter(row => row.model === payment.model && row.year === payment.year && (row.model === "100" || row.quarter === payment.quarter));
    let rest = BigInt(payment.minor);
    const exact = same.find(row => left(row) === rest);
    const chosen: string[] = [];
    for (const row of exact ? [exact] : same) {
      if (rest <= 0n || left(row) <= 0n) continue;
      const part = rest < left(row) ? rest : left(row);
      pay(row, { kind: "archive", id: payment.id, date: payment.paidOn }, part);
      rest -= part;
      chosen.push(row.key);
    }
    if (same.length && rest > 0n) overpaid.push({ payment: payment.id, minor: rest.toString() });
    chosenFor.set(payment.id, chosen[0] ?? same[0]?.key ?? null);
    if (payment.bank) {
      const twin = debitsByKey.get(debitKey({ account: payment.bank.account, id: payment.bank.operationId }));
      if (twin && !used.has(debitKey(twin))) used.set(debitKey(twin), { obligation: chosenFor.get(payment.id) ?? null, twin: true });
    }
  }
  // The obligation an archive payment paid (its first, when it paid several rectificativas of a period — K1 review 7).
  const ownerOf = (payment: ArchiveTaxPayment) => obligations.find(row => row.key === chosenFor.get(payment.id));
  const inWindow = (debit: BankTaxDebit, slot: Pick<Slot, "opensOn" | "dueOn">) => debit.date >= slot.opensOn && debit.date <= addDays(slot.dueOn, lateDays);
  const late = (debit: BankTaxDebit, slot: Pick<Slot, "dueOn">) => debit.date > addDays(slot.dueOn, lateDays) && daysBetween(slot.dueOn, debit.date) <= lateHorizonDays;
  const looseTwin = (payment: ArchiveTaxPayment, debit: BankTaxDebit) => !payment.bank && debit.minor === payment.minor
    && Math.abs(daysBetween(payment.paidOn, debit.date)) <= twinDays;

  // (b) The owner's word, before any guess: the debits he chose are his. A chosen debit that an archive payment of another
  // obligation is (linked to it) or may be (its sum within 10 days, no linked line) is a conflict: the obligation «требует
  // сверки» with that explanation — never paid by it silently, never a debt silently.
  const owner = new Map<string, SettledObligation["owner"]>();
  const conflicts = new Map<string, { debit: BankTaxDebit; archive: string }>();
  const alike = new Map<string, string>();
  /** The other side: the term the archive payment paid, and the term the owner's debit went to. */
  const alikeArchive = new Map<string, string>();
  for (const link of [...input.links].sort((a, b) => a.obligation.localeCompare(b.obligation))) {
    const own = obligations.find(row => row.key === link.obligation);
    if (!own || owner.has(own.key)) continue;
    if ("mark" in link) {
      owner.set(own.key, link.mark);
      if (link.mark === "paid_elsewhere" && left(own) > 0n) pay(own, { kind: "elsewhere", id: own.key, date: null }, left(own));
      continue;
    }
    owner.set(own.key, "debits");
    for (const ref of [...link.debits].sort((a, b) => debitKey(a).localeCompare(debitKey(b)))) {
      const debit = debitsByKey.get(debitKey(ref));
      if (!debit) continue;
      const linked = used.get(debitKey(debit));
      // Taken by another word, or the archive payment of this very obligation (already paid by it): nothing to add.
      if (linked && (!linked.twin || linked.obligation === own.key)) continue;
      // The archive payment's own bank line (linked in the archive) is a fact: chosen for another term — a conflict.
      if (linked?.twin) {
        conflicts.set(own.key, { debit, archive: linked.obligation ?? "архива" });
        continue;
      }
      // An archive payment of the same sum within 10 days without its bank line is a guess: the owner's word wins, the
      // likeness is said (review 1 of the second queue, finding 4).
      const guess = archive.filter(payment => looseTwin(payment, debit)).map(ownerOf).find(row => row && row.key !== own.key)?.key ?? null;
      if (guess) {
        alike.set(own.key, guess);
        alikeArchive.set(guess, own.key);
      }
      used.set(debitKey(debit), { obligation: own.key, twin: false });
      if (left(own) > 0n) pay(own, { kind: "owner", id: `${debit.account}:${debit.id}`, date: debit.date }, BigInt(debit.minor));
    }
  }

  // Archive payments with no linked operation: the earliest free debit of the same amount within 10 days is their own —
  // unless it is exactly what another obligation still open asks (in or after its window): then it may be either, and it
  // is a candidate of that obligation, not silently the archive's.
  const doubt = new Map<string, BankTaxDebit>();
  for (const payment of archive) {
    if (payment.bank) continue;
    const twin = bank.find(row => !used.has(debitKey(row)) && !doubt.has(debitKey(row)) && looseTwin(payment, row));
    if (!twin) continue;
    const mine = ownerOf(payment)?.key ?? null;
    const rival = obligations.some(row => row.key !== mine && left(row) > 0n && !owner.has(row.key)
      && slotsOf(row, paid.get(row.key)!).some(slot => BigInt(twin.minor) === slot.minor && (inWindow(twin, slot) || late(twin, slot))));
    if (rival) doubt.set(debitKey(twin), twin);
    else used.set(debitKey(twin), { obligation: mine, twin: true });
  }

  // (c) Automatic, on what is left, in rounds: each round takes every pair unique on both sides at once (so the order of
  // the input does not matter), then looks again at what is left — an obligation settled for sure no longer competes for
  // the debits after it (II quarter paid in its window, the III quarter's debit is then the III quarter's alone).
  const openNow = () => obligations.filter(row => left(row) > 0n && !owner.has(row.key));
  const freeNow = () => bank.filter(row => !used.has(debitKey(row)) && !doubt.has(debitKey(row)));
  const take = (key: string, debits: readonly BankTaxDebit[]) => {
    const own = obligations.find(row => row.key === key)!;
    for (const debit of debits) {
      used.set(debitKey(debit), { obligation: key, twin: false });
      pay(own, { kind: "auto", id: `${debit.account}:${debit.id}`, date: debit.date }, BigInt(debit.minor));
    }
  };
  /** A debit inside the window of some obligation (paid or not) belongs to that window: it is no late payment of another sum. */
  const windowed = (debit: BankTaxDebit) => obligations.some(row => row.instalments.some(item => inWindow(debit, item)));
  /**
   * Every obligation a debit could have paid: exactly what it asks in or after its window; any amount inside its window; any
   * amount after its deadline only when the debit is inside no obligation's window (a late payment of another sum, not the
   * next quarter's payment). Without a candidate an unpaid obligation is «не внесено».
   */
  const fitsOf = (debit: BankTaxDebit, open: readonly TaxObligation[], slots: readonly Slot[]) => new Set([
    ...slots.filter(slot => BigInt(debit.minor) === slot.minor && (inWindow(debit, slot) || late(debit, slot))).map(slot => slot.obligation),
    ...open.filter(row => row.instalments.some(item => inWindow(debit, item) || (!windowed(debit) && late(debit, item)))).map(row => row.key)]);
  for (let round = 0; round < 64; round++) {
    const open = openNow();
    const free = freeNow();
    const slots = open.flatMap(row => slotsOf(row, paid.get(row.key)!));
    const exact = (debit: BankTaxDebit) => slots.filter(slot => BigInt(debit.minor) === slot.minor && (inWindow(debit, slot) || late(debit, slot)));
    const auto = new Map<string, BankTaxDebit[]>();
    for (const debit of free) {
      const own = exact(debit);
      // Exactly one obligation it could be (in or after a window), it is inside that one's window, and that one has no
      // other debit of its amount inside its window.
      if (new Set(own.map(slot => slot.obligation)).size !== 1 || own.length !== 1 || !inWindow(debit, own[0])) continue;
      if (free.filter(other => other !== debit && BigInt(other.minor) === own[0].minor && inWindow(other, own[0])).length) continue;
      auto.set(own[0].obligation, [...auto.get(own[0].obligation) ?? [], debit]);
    }
    // Failing a single debit: the one set of debits in an obligation's window that only it could take, summing exactly.
    if (!auto.size) {
      for (const row of open) {
        const own = slots.filter(slot => slot.obligation === row.key);
        if (own.some(slot => free.some(debit => BigInt(debit.minor) === slot.minor && (inWindow(debit, slot) || late(debit, slot))))) continue;
        const only = free.filter(debit => {
          const where = fitsOf(debit, open, slots);
          return where.size === 1 && where.has(row.key);
        });
        if (only.length < 2 || only.length > 12) continue;
        const found: BankTaxDebit[][] = [];
        for (const slot of own) {
          for (let mask = 1; mask < 1 << only.length && found.length < 2; mask++) {
            const chosen = only.filter((_, index) => mask & (1 << index));
            if (chosen.length >= 2 && chosen.every(debit => inWindow(debit, slot))
              && chosen.reduce((sum, debit) => sum + BigInt(debit.minor), 0n) === slot.minor) found.push(chosen);
          }
        }
        if (found.length === 1) auto.set(row.key, found[0]);
      }
    }
    let changed = false;
    for (const [key, debits] of auto) {
      const own = obligations.find(row => row.key === key)!;
      // Two exact matches of one obligation (its instalments) beyond what it asks: none is taken — the owner decides.
      if (debits.reduce((sum, debit) => sum + BigInt(debit.minor), 0n) > left(own)) continue;
      take(key, debits);
      changed = true;
    }
    if (!changed) break;
  }

  // What is left: candidates of each obligation still not paid.
  const rest = freeNow();
  const finalOpen = openNow();
  const finalSlots = finalOpen.flatMap(row => slotsOf(row, paid.get(row.key)!));
  const settled = obligations.map((row): SettledObligation => {
    const remaining = left(row);
    const done = paid.get(row.key)!;
    const base = { key: row.key, totalMinor: total(row).toString(), paidMinor: done.toString(), leftMinor: remaining.toString(),
      sources: sources.get(row.key)!, owner: owner.get(row.key) ?? null };
    if (remaining <= 0n) {
      const guess = alike.get(row.key);
      const chosen = alikeArchive.get(row.key);
      return { ...base, status: "paid", candidates: [], reason: guess
        ? `выбранное вами списание той же суммы и даты, что и платёж архива AEAT за ${guess} без связи с выпиской, — проверьте, что это не он`
        : chosen ? `платёж архива AEAT без связи с выпиской той же суммы и даты, что и списание, выбранное вами для ${chosen}, — проверьте, что он оплатил этот срок`
        : null };
    }
    const conflict = conflicts.get(row.key);
    if (conflict) {
      return { ...base, status: "review", candidates: [conflict.debit],
        reason: `выбранное вами списание совпадает по сумме и дате с платежом архива AEAT за ${conflict.archive} — проверьте, что оно оплатило` };
    }
    const instalment = row.model === "100" && done === BigInt(row.instalments[0].minor);
    if (owner.get(row.key) === "debits" && done > 0n && !row.filed && !instalment) {
      return { ...base, status: "review", candidates: [],
        reason: `выбранное списание меньше оценки Ledger на ${euro(remaining.toString())}, поданная сумма не внесена — внесите результат подачи или отметьте «оплачено иначе»` };
    }
    if (owner.has(row.key)) return { ...base, status: "open", candidates: [], reason: null };
    const doubtful = [...doubt.values()].filter(debit => slotsOf(row, done).some(slot => BigInt(debit.minor) === slot.minor
      && (inWindow(debit, slot) || late(debit, slot))));
    if (doubtful.length) {
      return { ...base, status: "review", candidates: doubtful,
        reason: "списание той же суммы, что и платёж архива AEAT без связи с выпиской, — это может быть он или оплата этого срока" };
    }
    const candidates = rest.filter(debit => fitsOf(debit, finalOpen, finalSlots).has(row.key));
    if (candidates.length) {
      const lateOnly = candidates.every(debit => !row.instalments.some(item => inWindow(debit, item)));
      return { ...base, status: "review", candidates, reason: lateOnly ? "налоговое списание после срока — возможно, поздняя оплата"
        : "есть налоговые списания, которые нельзя однозначно отнести к этому сроку" };
    }
    // Paid in part on Ledger's estimate: the filed sum is not known. The first instalment of 100 paid is no doubt.
    if (done > 0n && !row.filed && !instalment) {
      return { ...base, status: "review", candidates: [], reason: "оплачено не всё по оценке Ledger, поданная сумма не внесена — внесите результат подачи" };
    }
    return { ...base, status: "open", candidates: [], reason: null };
  });
  return { obligations: settled, overpaid, debits: bank.map(row => ({ account: row.account, id: row.id, obligation: used.get(debitKey(row))?.obligation ?? null,
    twin: used.get(debitKey(row))?.twin ?? false })) };
}

/** The exact amounts an obligation may still be paid with. 100: an instalment or the whole return (in the first window). */
function slotsOf(row: TaxObligation, paid: bigint): Slot[] {
  const whole = total(row) - paid;
  if (row.instalments.length === 1 || paid > 0n) {
    // Paid in part: what is left, in the window of the instalment not yet covered.
    let covered = 0n;
    const next = row.instalments.find(item => (covered += BigInt(item.minor)) > paid) ?? row.instalments.at(-1)!;
    return [slotOf(row.key, whole, next)];
  }
  return [slotOf(row.key, whole, row.instalments[0]), ...row.instalments.map(item => slotOf(row.key, BigInt(item.minor), item))];
}
