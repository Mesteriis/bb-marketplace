// K3b: the period journal — the one point of freezing (spec docs/specs/2026-12-08-period-close-design.md §3). Each freeze
// Ledger keeps (the month's calculation version F1, a closed year F5, a filing F6–F8, a declaration in the AEAT archive F10,
// an asset's frozen write-off F11) has a key; the journal holds one entry when the freeze appears and one when it goes,
// with who, when, why and a reference to the snapshot that holds the figures — the content is never copied. Append only.
// A follow compares the freezes with the journal and appends what is missing: at the start and a restore with the reason
// `migration` and the day of the freeze's own record (the move of K3b), at the owner's action with the owner and the
// moment. The guard names any disagreement by its period.
import { z } from "zod";
import { dayText, romanQuarter } from "../spain-tax/text.ts";

export const journalLevel = z.enum(["month", "quarter", "year"]);
/** closed — a month's calculation or an asset's write-off fixed, a quarter closed without filing; filed — a filing or a
 *  declaration in the archive; closed_year — the IRPF year; reopened — the freeze taken off; superseded — replaced by a
 *  later record of the same period (a provisional list by the owner's filing). */
export const journalAction = z.enum(["closed", "filed", "closed_year", "reopened", "superseded"]);
export const journalEntry = z.strictObject({
  id: z.string().min(1).max(100), key: z.string().min(1).max(1000), level: journalLevel,
  /** `2026`, `2026-Q3`, `2026-11`. */
  period: z.string().regex(/^\d{4}(-Q[1-4]|-(0[1-9]|1[0-2]))?$/u),
  action: journalAction, actor: z.string().min(1).max(200), at: z.iso.datetime(),
  /** `migration` — written by the move from the freezes kept before K3b; otherwise the owner's reason or `null`. */
  // 500 characters of the owner (checked by «Переоткрыть»), each up to two UTF-16 units.
  reason: z.string().max(1000).nullable(),
  /** The snapshot holding the figures: its table and key. */
  ref: z.strictObject({ store: z.string().min(1).max(100), id: z.string().min(1).max(1000) }),
  /** A derived text: clipped to its limit (`clipLabel`); the full names stay in the snapshot the reference names. */
  label: z.string().max(300),
  /** What a closing fixed, by reference (a quarter closed without filing: its months' calculation versions). */
  fixed: z.strictObject({ store: z.string().min(1).max(100), id: z.string().min(1).max(1000) }).array().max(500).optional(),
});
export type JournalEntry = z.output<typeof journalEntry>;

/** A freeze Ledger keeps today, as the journal names it; `on` — the day of its own record. */
export type FreezeKey = Pick<JournalEntry, "key" | "level" | "period" | "ref" | "label"> & { action: "closed" | "filed" | "closed_year"; on: string };

/** A label to the journal's limit (review 1, finding 1): never a refusal of a freeze for a long name of the owner's. */
export const labelLimit = 300;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Whole graphemes up to the limit with «…» (tails of K3: an emoji with a skin tone or a ZWJ family goes whole or not at all). */
export const clipLabel = (text: string) => {
  if (text.length <= labelLimit) return text;
  let kept = "";
  for (const { segment } of graphemes.segment(text)) {
    if (kept.length + segment.length > labelLimit - 1) break;
    kept += segment;
  }
  return `${kept}…`;
};

const releasing = new Set<JournalEntry["action"]>(["reopened", "superseded"]);
/** Keys the journal itself holds (a quarter closed without filing): no other store has them, a follow never releases them. */
export const nativeKey = (key: string) => key.startsWith("close:");

/** The keys whose last entry freezes. */
export function activeKeys(journal: readonly JournalEntry[]) {
  const last = new Map<string, JournalEntry>();
  for (const entry of journal) last.set(entry.key, entry);
  return new Set([...last.values()].filter(entry => !releasing.has(entry.action)).map(entry => entry.key));
}

/**
 * What to append so the journal matches the freezes: a freeze not active in the journal — its entry; an active key whose
 * freeze is gone — «reopened» (a year) or «superseded». Under `migration` an entry takes the day of its freeze's record.
 */
export function journalFollow(current: readonly FreezeKey[], journal: readonly JournalEntry[],
  context: { actor: string; at: string; reason: string | null; newId(): string }): JournalEntry[] {
  const active = activeKeys(journal);
  const last = new Map<string, JournalEntry>();
  for (const entry of journal) last.set(entry.key, entry);
  const keys = new Set(current.map(item => item.key));
  const result: JournalEntry[] = [];
  for (const item of current) {
    if (active.has(item.key)) continue;
    const { on, ...rest } = item;
    result.push({ id: context.newId(), ...rest, label: clipLabel(rest.label), actor: context.actor,
      at: context.reason === "migration" ? `${on}T00:00:00.000Z` : context.at, reason: context.reason });
  }
  for (const key of active) {
    if (keys.has(key) || nativeKey(key)) continue;
    const was = last.get(key)!;
    result.push({ id: context.newId(), key, level: was.level, period: was.period, action: was.action === "closed_year" ? "reopened" : "superseded",
      actor: context.actor, at: context.at, reason: context.reason, ref: was.ref, label: was.label });
  }
  return result;
}

const twice: Record<JournalEntry["action"], string> = { closed: "закрыто дважды", filed: "подано дважды", closed_year: "год закрыт дважды",
  reopened: "переоткрыто дважды", superseded: "заменено дважды" };
/** Two entries of a key in a row with the same action (review 1, finding 4): a double action already written, named. */
export function journalRepeats(journal: readonly JournalEntry[]) {
  const last = new Map<string, JournalEntry>();
  const found: { period: string; text: string }[] = [];
  for (const entry of journal) {
    const was = last.get(entry.key);
    if (was && was.action === entry.action) found.push({ period: periodName(entry.period),
      text: `В журнале периода две записи подряд «${entry.label}»: ${twice[entry.action]} — проверьте, не было ли двойного действия.` });
    last.set(entry.key, entry);
  }
  return found;
}

/** A period's name as the screen says it. */
export function periodName(period: string) {
  const quarter = /^(\d{4})-Q([1-4])$/u.exec(period);
  return quarter ? `${romanQuarter[Number(quarter[2]) - 1]} квартал ${quarter[1]}` : period;
}

const monthWords = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const listed = (items: readonly string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} и ${items.at(-1)}` : items[0] ?? "";

/** Months in words, as Ledger writes them: «декабрь 2026», «октябрь и ноябрь 2026», «октябрь–декабрь 2026» (three and more in a row); years apart by a comma. */
export function monthsWords(months: readonly string[]) {
  const years = new Map<string, number[]>();
  for (const month of [...new Set(months)].sort()) years.set(month.slice(0, 4), [...years.get(month.slice(0, 4)) ?? [], Number(month.slice(5, 7))]);
  return [...years].map(([year, numbers]) => {
    const runs: number[][] = [];
    for (const number of numbers) {
      const run = runs.at(-1);
      if (run && run.at(-1)! + 1 === number) run.push(number);
      else runs.push([number]);
    }
    const words = runs.flatMap(run => run.length >= 3 ? [`${monthWords[run[0] - 1]}–${monthWords[run.at(-1)! - 1]}`] : run.map(number => monthWords[number - 1]));
    return `${listed(words)} ${year}`;
  }).join(", ");
}

/** The journal against the freezes: each disagreement named by its period (a writer that did not follow). */
export function journalChecks(current: readonly FreezeKey[], journal: readonly JournalEntry[]) {
  const active = activeKeys(journal);
  const last = new Map<string, JournalEntry>();
  for (const entry of journal) last.set(entry.key, entry);
  const keys = new Set(current.map(item => item.key));
  return [
    ...current.filter(item => !active.has(item.key)).map(item => ({ period: periodName(item.period),
      text: `Заморозка «${item.label}» (${dayText(item.on)}) не записана в журнал периода.` })),
    ...[...active].filter(key => !keys.has(key) && !nativeKey(key)).map(key => {
      const was = last.get(key)!;
      return { period: periodName(was.period), text: `В журнале периода «${was.label}» (${dayText(was.at.slice(0, 10))}) действует, а заморозки в Ledger больше нет.` };
    }),
  ];
}
