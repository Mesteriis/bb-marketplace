// «Escaso valor» (art. 12.3.e LIS) as versions in time: a new item up to the unit limit is written off at once, up to the
// annual cap. The law's version and the owner's own ones; an asset takes the version in force on its day of putting to
// use, never today's. A closed period (a filed 130 or 100, a year the owner closed) keeps its deductions: no version may
// start inside it, and the decision of an asset of a closed period is frozen into the asset.
import { z } from "zod";
import { dayText, euro } from "../spain-tax/text.ts";
import { writeOffs, type FixedAsset } from "./assets.ts";
import { assetGroup, type AssetGroup } from "./groups.ts";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();

const ruleFields = {
  /** A version is never rewritten: a change is a new version with its own id; the only change it takes is its end (`checkEnd`). */
  id: z.string().min(1).max(256),
  /** How a norm says when it acts: `date` — «a partir de la entrada en vigor», by the day the asset is put to use;
   * `period` — «para los períodos impositivos que se inicien a partir de…», by the tax period (the IRPF year) of it. */
  scope: z.enum(["date", "period"]),
  /** The first day: for `period` — 1 January of the first tax period. */
  from: day,
  /** The last day included (a temporary measure); `null` — open. For `period` — 31 December of the last period. */
  until: day.nullable(),
  /** «Применить с …»: when the version reaches into a closed period, it applies only from this day (for `period` — the
   * 1 January of the first open tax period) on. */
  appliedFrom: day.nullable(),
  unitLimitMinor: unsignedMinor, annualCapMinor: unsignedMinor,
  source: z.string().trim().min(1).max(500),
  setBy: z.enum(["law", "owner"]),
  /** Which version decides when several act on an asset: the greater. A special norm may outrank a general one whatever its
   * date (lex specialis); never chosen by date on its own. */
  priority: z.int().min(0).max(1000),
  /** Why this priority: «lex specialis: …», the norm. */
  priorityBasis: z.string().trim().min(1).max(500),
  /** Which assets it is for: the groups of the table (`null` — all) and new, used or any. A special norm is usually narrower. */
  sphere: z.strictObject({ groups: assetGroup.array().min(1).nullable(), condition: z.enum(["new", "used", "any"]) }),
};
type RuleShape = { scope: "date" | "period"; from: string; until: string | null; appliedFrom: string | null };
function ruleShape(value: RuleShape, context: z.RefinementCtx) {
  const problem = (message: string, path: string) => context.addIssue({ code: "custom", message, path: [path] });
  if (value.until && value.until < value.from) problem("«По» не раньше «с».", "until");
  if (value.scope === "period") {
    if (!value.from.endsWith("-01-01")) problem("Налоговый период IRPF — календарный год: начало 1 января.", "from");
    if (value.until && !value.until.endsWith("-12-31")) problem("Налоговый период IRPF — календарный год: конец 31 декабря.", "until");
    if (value.appliedFrom && !value.appliedFrom.endsWith("-01-01")) problem("Применить можно с налогового периода — с 1 января.", "appliedFrom");
  }
}
export const lowValueRule = z.strictObject(ruleFields).superRefine(ruleShape);
export type LowValueRule = z.output<typeof lowValueRule>;
/** What the owner sends: the id is given by the store. */
const { id: _id, ...inputFields } = ruleFields;
export const lowValueRuleInput = z.strictObject(inputFields).superRefine(ruleShape);
/** The wire shape of an owner's version: the form rules are checked by the service, which names the field in its refusal. */
export const lowValueRuleWire = z.strictObject(inputFields);
const fieldNames: Record<string, string> = { scope: "Как действует", from: "С", until: "По", appliedFrom: "Применить с", unitLimitMinor: "Порог за единицу",
  annualCapMinor: "Лимит в год", source: "Источник", priority: "Приоритет", priorityBasis: "Основание приоритета", sphere: "Сфера", setBy: "Кем задано" };
/** «По: Налоговый период IRPF — календарный год: конец 31 декабря.» */
export const ruleIssues = (error: z.ZodError) => error.issues.map(issue => `${fieldNames[String(issue.path[0])] ?? String(issue.path[0] ?? "Версия")}: ${issue.message}`).join(" ");
export type LowValueRuleInput = z.output<typeof lowValueRuleInput>;

/** The law in force: LIS art. 12.3.e since the Ley 27/2014 (periods from 1 January 2015), unchanged by RDL 43/2026. */
export const lawRules: readonly LowValueRule[] = [{ id: "law-2015-01-01", scope: "period", from: "2015-01-01", until: null, appliedFrom: null,
  unitLimitMinor: "30000", annualCapMinor: "2500000", source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law",
  priority: 0, priorityBasis: "общая норма LIS 12.3.e", sphere: { groups: null, condition: "new" } }];

/** The decision of an asset of a closed period, kept with it. */
export const writeOffSnapshot = z.strictObject({
  method: z.enum(["free", "table"]),
  /** The deciding version's unit limit and start; `null` — none decided (a conflict, or no version acted). */
  unitLimitMinor: unsignedMinor.nullable(), ruleFrom: day.nullable(),
  /** The deciding version's source, or why none decided. */
  source: z.string(), frozenOn: day,
});
export type WriteOffSnapshot = z.output<typeof writeOffSnapshot>;

export const effectiveFrom = (rule: LowValueRuleInput) => rule.appliedFrom ?? rule.from;

/** Does a version act on a day (an asset put to use that day, the tax period it falls in). */
export const covers = (rule: LowValueRuleInput, date: string) => effectiveFrom(rule) <= date && (!rule.until || date <= rule.until);

/** Is an asset within a version's sphere: its group and whether it is new. */
export const fits = (rule: LowValueRuleInput, asset: { group: AssetGroup; isNew: boolean }) =>
  (!rule.sphere.groups || rule.sphere.groups.includes(asset.group))
  && (rule.sphere.condition === "any" || (rule.sphere.condition === "new") === asset.isNew);

export type RuleChoice = {
  /** The version that decides; `null` — none acts on the asset, or a conflict. */
  rule: LowValueRule | null;
  /** Versions of the same, highest priority acting on it: no silent choice. */
  conflict: LowValueRule[];
  /** Versions acting on it that the chosen one outranks. */
  overridden: LowValueRule[];
};

/** The version for an asset: of those acting on its day (by date or by tax period) and its sphere, the highest priority.
 * Dates never decide by themselves; after a temporary version ends, the others act again. */
export function chooseRule(rules: readonly LowValueRule[], asset: { inServiceOn: string; group: AssetGroup; isNew: boolean }): RuleChoice {
  const acting = rules.filter(rule => covers(rule, asset.inServiceOn) && fits(rule, asset));
  if (!acting.length) return { rule: null, conflict: [], overridden: [] };
  const top = Math.max(...acting.map(rule => rule.priority));
  const best = acting.filter(rule => rule.priority === top);
  if (best.length > 1) return { rule: null, conflict: best, overridden: acting.filter(rule => rule.priority < top) };
  return { rule: best[0], conflict: [], overridden: acting.filter(rule => rule !== best[0]) };
}

const until = (rule: LowValueRuleInput) => rule.until ?? "9999-12-31";
/** Two versions meet: their days overlap and some asset could be in both spheres. */
function meet(a: LowValueRuleInput, b: LowValueRuleInput) {
  const days = effectiveFrom(a) <= until(b) && effectiveFrom(b) <= until(a);
  const groups = !a.sphere.groups || !b.sphere.groups || a.sphere.groups.some(group => b.sphere.groups!.includes(group));
  const condition = a.sphere.condition === "any" || b.sphere.condition === "any" || a.sphere.condition === b.sphere.condition;
  return days && groups && condition;
}

/** A version with the priority of another it meets is a conflict: no rule would decide between them. */
export function conflictOf(rule: LowValueRuleInput, rules: readonly LowValueRule[]): string | null {
  const other = rules.find(item => item.priority === rule.priority && meet(item, rule));
  return other ? `Конфликт: ${describeRule(other)} с тем же приоритетом ${rule.priority} действует для тех же средств и дней. Укажите приоритет и основание (например, «lex specialis: …»), чтобы было ясно, какая норма главнее.` : null;
}

/** «…; приоритет 10 (lex specialis: …)». */
export const ruleLabel = (rule: LowValueRuleInput) => `${describeRule(rule)}; приоритет ${rule.priority} (${rule.priorityBasis})`;

/** «версия владельца 600,00 € за единицу, по налоговому периоду 2026», for the preview and the register. */
export function describeRule(rule: LowValueRuleInput) {
  const who = rule.setBy === "law" ? "закон" : "версия владельца";
  const start = effectiveFrom(rule);
  const when = rule.scope === "period"
    ? rule.until && rule.until.slice(0, 4) === start.slice(0, 4) ? `по налоговому периоду ${start.slice(0, 4)}`
      : `по налоговым периодам с ${start.slice(0, 4)}${rule.until ? ` по ${rule.until.slice(0, 4)}` : ""}`
    : `по дате ввода с ${dayText(start)}${rule.until ? ` по ${dayText(rule.until)}` : ""}`;
  return `${who} ${euro(rule.unitLimitMinor)} за единицу, ${when}`;
}

const quarterEnd = (year: number, quarter: number) => `${year}-${String(quarter * 3).padStart(2, "0")}-${quarter === 1 || quarter === 4 ? "31" : "30"}`;
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The last day of the closed periods: a quarter of a filed 130, a year of a filed 100 or one the owner closed. */
export function closedThrough(input: { declarations: readonly { model: string; year: number; quarter: number | null }[]; closedYears: readonly number[] }) {
  const ends = [
    ...input.declarations.flatMap(row => row.model === "130" && row.quarter ? [quarterEnd(row.year, row.quarter)]
      : row.model === "100" ? [`${row.year}-12-31`] : []),
    ...input.closedYears.map(year => `${year}-12-31`),
  ].sort();
  return ends.at(-1) ?? null;
}

/** May an owner's version be saved or removed: limits above zero; it starts on the first open day or later — after the
 * closed periods, or without them not before `floor` (the start of the activity): the law's past is never rewritten. */
export function checkRule(rule: LowValueRuleInput, closed: string | null, floor: string | null):
  { ok: boolean; firstOpenDay: string | null; reason: string | null } {
  const openDay = closed ? nextDay(closed) : floor;
  // A tax period version starts on a whole open period: the first 1 January on or after the first open day; without
  // closed periods the period of the floor is open.
  const firstOpenDay = rule.scope === "period" && openDay
    ? closed ? openDay.endsWith("-01-01") ? openDay : `${Number(openDay.slice(0, 4)) + 1}-01-01` : `${openDay.slice(0, 4)}-01-01`
    : openDay;
  if (rule.unitLimitMinor === "0" || rule.annualCapMinor === "0") {
    return { ok: false, firstOpenDay, reason: "Порог за единицу и годовой лимит — больше нуля." };
  }
  if (!firstOpenDay || effectiveFrom(rule) >= firstOpenDay) return { ok: true, firstOpenDay, reason: null };
  if (!closed) {
    return { ok: false, firstOpenDay, reason: `Версия владельца не может начинаться раньше ${dayText(firstOpenDay)} (начало деятельности или первый открытый день): прошлое по закону не переписывается.` };
  }
  if (rule.scope === "period") {
    return { ok: false, firstOpenDay, reason: `Период по ${dayText(closed)} закрыт (поданы декларации): версия по налоговому периоду ${effectiveFrom(rule).slice(0, 4)} изменила бы его вычеты. Укажите «применить с налогового периода» не раньше ${firstOpenDay.slice(0, 4)}.` };
  }
  return { ok: false, firstOpenDay, reason: `Период по ${dayText(closed)} закрыт (поданы декларации): версия с ${dayText(effectiveFrom(rule))} изменила бы его вычеты. Укажите «применить с даты» не раньше ${dayText(firstOpenDay)}.` };
}

/** May an owner's version end on `until` (its last day): after a repeal the version stops acting from the next day. It
 * never ends inside a closed period (their deductions stay), never before it starts, never later than it already ends;
 * a tax period version ends on 31 December. The only change a stored version ever takes. */
export function checkEnd(rule: LowValueRule, until: string, closed: string | null): { ok: boolean; reason: string | null } {
  if (rule.setBy !== "owner") return { ok: false, reason: "Версия закона задана в коде: её окончание — правка расчёта." };
  if (rule.scope === "period" && !until.endsWith("-12-31")) return { ok: false, reason: "Налоговый период IRPF — календарный год: конец 31 декабря." };
  if (until < rule.from) return { ok: false, reason: `Версия начинается ${dayText(rule.from)}: окончание не раньше начала.` };
  if (rule.until && until >= rule.until) return { ok: false, reason: `Версия уже заканчивается ${dayText(rule.until)}.` };
  if (closed && until < closed) {
    return { ok: false, reason: `Период по ${dayText(closed)} закрыт (поданы декларации): окончание раньше изменило бы его вычеты. Укажите день не раньше ${dayText(closed)}.` };
  }
  return { ok: true, reason: null };
}

/** Words for a free write-off by a version. */
export const freeNote = (rule: { unitLimitMinor: string; from: string; source: string }) =>
  `Списано сразу, escaso valor: до ${euro(rule.unitLimitMinor)} за единицу, с ${dayText(rule.from)} (${rule.source}).`;
export const usedNote = "Б/у: libertad de amortización ст. 12.3.e LIS только для новых — по таблице.";
export const conflictNote = (rules: readonly LowValueRule[]) =>
  `Конфликт версий порога с одинаковым приоритетом ${rules[0].priority}: ${rules.map(describeRule).join("; ")} — укажите приоритет и основание; расчёт неполный, пока по таблице.`;
export const overCapNote = (cap: string) => `Сверх годового лимита escaso valor ${euro(cap)} — по таблице.`;

/** Assets of the closed periods keep their decision: frozen into the asset the first time its period is closed. */
export function freezeClosed(assets: readonly FixedAsset[], rules: readonly LowValueRule[], closed: string | null, today: string): FixedAsset[] {
  if (!closed) return [...assets];
  const decided = writeOffs(assets, rules);
  return assets.map(asset => {
    if (asset.writeOff || asset.inServiceOn > closed) return asset;
    const choice = chooseRule(rules, asset);
    const method = decided.get(asset.id)?.free ? "free" as const : "table" as const;
    if (!choice.rule) {
      const why = choice.conflict.length ? `конфликт версий порога с приоритетом ${choice.conflict[0].priority} — по таблице`
        : `ни одна версия не действует${asset.isNew ? "" : " (б/у)"} — по таблице`;
      return { ...asset, writeOff: { method, unitLimitMinor: null, ruleFrom: null, source: why, frozenOn: today } };
    }
    return { ...asset, writeOff: { method, unitLimitMinor: choice.rule.unitLimitMinor, ruleFrom: choice.rule.from, source: choice.rule.source,
      frozenOn: today } };
  });
}

/** Assets of the closed periods not frozen yet whose versions conflict: closing freezes them by the table — warn. */
export function frozenConflicts(assets: readonly FixedAsset[], rules: readonly LowValueRule[], closed: string | null) {
  if (!closed) return [];
  return assets.filter(asset => !asset.writeOff && asset.inServiceOn <= closed && chooseRule(rules, asset).conflict.length > 0);
}
