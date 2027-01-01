// К2 (T1575): разбор `plan.json` техлида. Карточки создаёт код, поэтому план проверяется здесь целиком; отказ — код и
// место, замечание техлиду из них складывает вызывающий.
import type { ExcludedFile } from "./introduction.ts";
import { z } from "zod";
import { validateDependencyEdges, type RustCorePort } from "./dependencies.ts";
import { SCOPE_PATH_HINT, ScopePaths } from "./card-scope.ts";
import { CheckCommands } from "./pipeline-commands.ts";
import { normalizePlanEstimate, type PlanEstimateFields } from "./pipeline-plan-estimates.ts";
import { REQUIREMENT_ID, type RequirementsRevision, type RequirementsFault } from "./pipeline-requirements.ts";

export const repairCardLimitReached = (cards: readonly { kind: string; phase: string }[], limit: number): boolean =>
  cards.filter(({ kind, phase }) => kind !== "verify" && phase !== "cancelled" && phase !== "archived").length >= limit;

export interface PlanCard extends PlanEstimateFields {
  readonly key: string;
  readonly title: string;
  readonly what: string;
  /** `null` — первая роль стадии. */
  readonly role: string | null;
  readonly label: string | null;
  readonly after: readonly string[];
  readonly commands: readonly string[];
  readonly covers?: readonly string[];
  readonly paths?: readonly string[];
  readonly schemeChanges?: readonly string[];
}

export interface PlanRejection {
  readonly ok: false;
  /** `missing` и `unreadable` называет тот, кто читает файл: разбор их не выдаёт. */
  readonly code: "missing" | "unreadable" | "not_json" | "shape" | "nested" | "too_many" | "duplicate_key" | "unknown_after" | "cycle" | "role" | "no_commands" | "core_unavailable"
    | "unknown_scheme_change" | "uncovered_requirements" | "unknown_requirement" | "duplicate_covers" | "requirements_revision_changed" | RequirementsFault["code"];
  /** Карточка плана, из-за которой отказ. */
  readonly key?: string;
  /** Поле, не прошедшее форму. */
  readonly field?: string;
  readonly detail?: string;
  /** Карточки цикла. */
  readonly path?: readonly string[];
  readonly ids?: readonly string[];
}

export type PlanParse = { readonly ok: true; readonly cards: readonly PlanCard[]; readonly excluded?: readonly ExcludedFile[]; readonly requirementsRevision?: RequirementsRevision } | PlanRejection;

export interface PlanContext {
  /** Проверка цикла — правило ядра. */
  readonly core: RustCorePort;
  readonly maxCards: number;
  /** Роли стадии, куда разворачивается план. */
  readonly roles: readonly string[];
  readonly verifyCount?: number;
  /** null — предложение снято при удалении карты, ссылки из сданного плана больше не действуют. */
  readonly schemeChanges?: readonly string[] | null;
  readonly requirements?: { readonly revision: RequirementsRevision & { readonly hasLevels?: true }; readonly ids: readonly string[] };
}

export const KEY_CHARS = 64;
const key = z.string().regex(new RegExp(`^[a-z0-9][a-z0-9_-]{0,${KEY_CHARS - 1}}$`));
const text = (max: number) => z.string().trim().min(1).max(max);
/** Описание и команды входят в поручение целиком, а оно ограничено профилем (ревью К5): пределы — по нему. */
export const PLAN_LIMITS = { title: 200, what: 5_000, role: 64, label: 80, after: 100 } as const;
export const PLAN_CARD = z.strictObject({
  key, title: text(PLAN_LIMITS.title), what: text(PLAN_LIMITS.what), role: text(PLAN_LIMITS.role).optional(), label: text(PLAN_LIMITS.label).optional(),
  after: z.array(key).max(PLAN_LIMITS.after), commands: CheckCommands.optional(), estimate: z.unknown().optional(), covers: z.unknown().optional(), paths: ScopePaths.optional(),
  schemeChanges: z.array(text(1024)).max(200).optional(),
});
const File = z.strictObject({ cards: z.array(z.unknown()).min(1) });
type Raw = z.infer<typeof PLAN_CARD>;

const reject = (code: PlanRejection["code"], extra: Omit<PlanRejection, "ok" | "code"> = {}): PlanRejection =>
  ({ ok: false, code, ...extra });

/** Отказ формы называет поле, а у карточки — и её ключ: без этого техлиду нечего чинить. */
function misshaped(error: z.ZodError, item?: unknown): PlanRejection {
  const issue = error.issues[0]!;
  const field = issue.code === "unrecognized_keys" ? [...issue.path, issue.keys[0]].join(".") : issue.path.join(".");
  const key = z.object({ key: z.string() }).safeParse(item);
  return reject("shape", { field, ...(key.success ? { key: key.data.key } : {}),
    ...(issue.path[0] === "paths" ? { detail: SCOPE_PATH_HINT } : {}) });
}

function json(source: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(source) };
  } catch {
    return null;
  }
}

/** Карточка внутри карточки: план не порождает планы. */
const Nested = z.object({ key: z.string(), cards: z.unknown().refine((value) => value !== undefined) });

function readCards(items: readonly unknown[]): readonly Raw[] | PlanRejection {
  const cards: Raw[] = [];
  for (const item of items) {
    const nested = Nested.safeParse(item);
    if (nested.success) return reject("nested", { key: nested.data.key });
    const card = PLAN_CARD.safeParse(item);
    if (!card.success) return misshaped(card.error, item);
    cards.push(card.data);
  }
  return cards;
}

/** Отказ по одной карточке; `keys` — все ключи файла. */
function faultOf(card: Raw, seen: ReadonlySet<string>, keys: ReadonlySet<string>, roles: readonly string[]): PlanRejection["code"] | null {
  if (seen.has(card.key)) return "duplicate_key";
  if (!card.commands?.length) return "no_commands";
  if (card.role !== undefined && !roles.includes(card.role)) return "role";
  return card.after.every((other) => keys.has(other)) ? null : "unknown_after";
}

function checkCards(cards: readonly Raw[], roles: readonly string[]): PlanRejection | null {
  const keys = new Set(cards.map((card) => card.key));
  const seen = new Set<string>();
  for (const card of cards) {
    const code = faultOf(card, seen, keys, roles);
    if (code !== null) return reject(code, { key: card.key });
    seen.add(card.key);
  }
  return null;
}

function checkCycle(core: RustCorePort, cards: readonly Raw[]): PlanRejection | null {
  const edges = cards.flatMap((card) => card.after.map((dependsOn) => ({ task: card.key, dependsOn })));
  const graph = validateDependencyEdges(core, [], edges);
  if (graph.ok) return null;
  return graph.error.code === "dependency_cycle" ? reject("cycle", { path: graph.error.path ?? [] }) : reject("core_unavailable");
}

const planCard = (card: Raw, verifyCount: number | undefined): PlanCard => ({
  key: card.key, title: card.title, what: card.what, role: card.role ?? null, label: card.label ?? null,
  after: [...new Set(card.after)], commands: card.commands ?? [],
  ...normalizePlanEstimate(card.estimate, verifyCount),
  ...(card.paths === undefined ? {} : { paths: [...new Set(card.paths)] }),
  ...(card.schemeChanges === undefined ? {} : { schemeChanges: [...new Set(card.schemeChanges)] }),
});

const Covers = z.array(z.string().regex(REQUIREMENT_ID));

function checkCovers(cards: readonly Raw[], base: NonNullable<PlanContext["requirements"]>, verifyCount?: number): PlanParse {
  const { hasLevels, ...revision } = base.revision;
  const allowed = new Set(base.ids);
  const found = new Set<string>();
  const covered: PlanCard[] = [];
  for (const card of cards) {
    const result = Covers.safeParse(hasLevels && card.covers === undefined ? [] : card.covers);
    if (!result.success) return reject("shape", { key: card.key, field: "covers" });
    const fault = coverFault(card.key, result.data, allowed);
    if (fault) return fault;
    for (const id of result.data) found.add(id);
    covered.push({ ...planCard(card, verifyCount), covers: result.data });
  }
  const ids = base.ids.filter((id) => !found.has(id));
  return ids.length ? reject("uncovered_requirements", { ids }) : { ok: true, cards: covered, requirementsRevision: revision };
}

function coverFault(key: string, covers: readonly string[], allowed: ReadonlySet<string>): PlanRejection | undefined {
  const unknown = [...new Set(covers.filter((id) => !allowed.has(id)))];
  if (unknown.length) return reject("unknown_requirement", { key, ids: unknown });
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of covers) (seen.has(id) ? duplicates : seen).add(id);
  if (duplicates.size) return reject("duplicate_covers", { key, ids: [...duplicates] });
}

function schemeFault(cards: readonly Raw[], ids: readonly string[] | undefined): PlanRejection | undefined {
  const known = new Set(ids);
  for (const card of cards) {
    const unknown = card.schemeChanges?.filter(id => !known.has(id));
    if (unknown?.length) return reject("unknown_scheme_change", { key: card.key, ids: [...new Set(unknown)] });
  }
}

export function parsePlan(source: string, context: PlanContext): PlanParse {
  const parsed = json(source);
  if (parsed === null) return reject("not_json");
  const file = File.safeParse(parsed.value);
  if (!file.success) return misshaped(file.error);
  if (file.data.cards.length > context.maxCards) return reject("too_many");
  const raw = readCards(file.data.cards);
  if ("ok" in raw) return raw;
  const cards = context.schemeChanges === null ? raw.map(({ schemeChanges: _removed, ...card }) => card) : raw;
  const fault = checkCards(cards, context.roles) ?? schemeFault(cards, context.schemeChanges ?? undefined) ?? checkCycle(context.core, cards);
  if (fault) return fault;
  if (context.requirements) return checkCovers(cards, context.requirements, context.verifyCount);
  const unexpected = cards.find((card) => card.covers !== undefined);
  if (unexpected) return reject("shape", { key: unexpected.key, field: "covers" });
  return { ok: true, cards: cards.map((card) => planCard(card, context.verifyCount)) };
}

export const PLAN_FLAG_LIMIT = 20;
type ReviewPosition = Pick<PlanCard, "key" | "after"> & {
  readonly covers?: readonly string[] | undefined;
  readonly paths?: readonly string[] | undefined;
};

function prerequisites(key: string, cards: ReadonlyMap<string, ReviewPosition>): ReadonlySet<string> {
  const found = new Set<string>();
  const pending = [...(cards.get(key)?.after ?? [])];
  for (const dependency of pending) {
    if (found.has(dependency)) continue;
    found.add(dependency);
    pending.push(...(cards.get(dependency)?.after ?? []));
  }
  return found;
}

type Overlap = readonly [string, string];

function sharedPaths(left: readonly string[], right: readonly string[]): Overlap | undefined {
  for (const a of left) {
    const b = right.find(path => a === path || a.startsWith(`${path}/`) || path.startsWith(`${a}/`));
    if (b !== undefined) return [a, b];
  }
}

function* reviewFlags(cards: readonly ReviewPosition[]): Generator<{ flag: string; overlap?: Overlap }> {
  const index = new Map(cards.map(card => [card.key, card]));
  const order = new Map(cards.map(card => [card.key, prerequisites(card.key, index)]));
  const scoped = cards.filter(card => card.paths?.length).map(card => ({
    key: card.key, paths: card.paths!.map(path => path.replace(/\/$/, "")),
  }));
  for (const card of cards) {
    if (!card.covers?.length) yield { flag: `empty:${card.key}` };
  }
  for (const [at, left] of scoped.entries()) {
    for (const right of scoped.slice(at + 1)) {
      if (order.get(left.key)?.has(right.key) || order.get(right.key)?.has(left.key)) continue;
      const overlap = sharedPaths(left.paths, right.paths);
      if (overlap) yield { flag: `overlap:${left.key}:${right.key}`, overlap };
    }
  }
}

export function planReviewFlags(cards: readonly ReviewPosition[]) {
  const flags: string[] = [];
  const overlaps = new Map<string, Overlap>();
  let omitted = 0;
  const ordered = [...cards].sort((a, b) => a.key < b.key ? -1 : a.key === b.key ? 0 : 1);
  for (const { flag, overlap } of reviewFlags(ordered)) {
    if (flags.length === PLAN_FLAG_LIMIT) {
      omitted++;
      continue;
    }
    flags.push(flag);
    if (overlap) overlaps.set(flag, overlap);
  }
  return { flags, omitted, ...(overlaps.size ? { overlaps } : {}) };
}
