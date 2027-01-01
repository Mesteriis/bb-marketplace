import { meaningfulCheck } from "../domain/pipeline-commands.ts";
import { z } from "zod";
import { ChangeProposal, type ChangeImpact, type ImpactPosition, type ImpactWork } from "../domain/pipeline-change-proposal.ts";
import type { RequirementItem } from "../domain/pipeline-requirements.ts";
import { PLAN_CARD, parsePlan, type PlanCard, type PlanContext, type PlanRejection } from "../domain/pipeline-plan.ts";

type PositionChange = ChangeProposal["positions"][number];
type ProposedCard = z.output<typeof PLAN_CARD>;
type Edge = { readonly from: string; readonly to: string };

interface InterfaceLinks {
  readonly key: string;
  readonly producers: readonly string[];
  readonly consumers: readonly string[];
}

export interface ImpactBase {
  readonly text: string;
  readonly plan: readonly PlanCard[];
  readonly requirements: readonly RequirementItem[];
  readonly highestRequirement: number;
  readonly context: PlanContext & { readonly requirements: NonNullable<PlanContext["requirements"]> };
  readonly facts: readonly ImpactWork[];
  readonly blocks: readonly Edge[];
  readonly interfaces: readonly InterfaceLinks[];
  readonly design?: string;
  readonly historicalKeys: readonly string[];
}

type ImpactFault = { readonly ok: false; readonly code: "invalid_proposal" | "analysis_incomplete" | "unknown_merge" | "compensation_required" | "meaningful_checks_required"; readonly ids?: readonly string[] };
type ImpactResult = { readonly ok: true; readonly value: ChangeImpact } | PlanRejection | ImpactFault;
const fail = (code: ImpactFault["code"], ids?: readonly string[]): ImpactFault => ({ ok: false, code, ...(ids ? { ids } : {}) });

function revisedRequirements(base: Pick<ImpactBase, "text" | "requirements" | "highestRequirement">, changes: ChangeProposal["requirements"]) {
  const items = new Map(base.requirements.map(item => [item.id, item]));
  const edits: ChangeImpact["changes"][number][] = [];
  const changed = new Set<string>();
  let high = base.highestRequirement;
  for (const operation of changes) {
    const id = operation.kind === "add" ? `R${++high}` : operation.id;
    const before = items.get(id);
    if ((operation.kind === "add") !== (before === undefined) || changed.has(id)) return undefined;
    changed.add(id);
    if (operation.kind === "withdraw") {
      if (!base.text.includes(operation.quote)) return undefined;
      items.delete(id);
      edits.push({ before: before!, after: null, reason: operation.reason });
      continue;
    }
    const after = { id, title: operation.title, check: operation.check, expected: operation.expected,
      ...(before?.level ? { level: before.level } : {}), notes: before?.notes ?? [], missing: [] };
    items.set(id, after);
    edits.push({ before: before ?? null, after, ...(operation.kind === "edit" ? { reason: operation.reason } : {}) });
  }
  return items.size > 0 ? { requirements: [...items.values()], changes: edits, changed } : undefined;
}

export function analyzeRequirementsChange(base: Pick<ImpactBase, "text" | "requirements" | "highestRequirement">, raw: ChangeProposal) {
  if (raw.positions.length > 0 || raw.interfaces.length > 0) return undefined;
  const revisions = revisedRequirements(base, raw.requirements);
  return revisions && { requirements: revisions.requirements, changes: revisions.changes, scenarios: raw.scenarios };
}

const nextCard = (action: PositionChange): ProposedCard | undefined => {
  if (action.kind === "remove") return action.compensation;
  return action.kind === "compatible" ? undefined : action.card;
};

const nextKey = (action: PositionChange): string | undefined =>
  nextCard(action)?.key ?? (action.kind === "remove" ? action.into : undefined);

function indexActions(base: ImpactBase, positions: ChangeProposal["positions"]) {
  const current = new Set(base.plan.map(card => card.key));
  const keys = new Set([...current, ...base.historicalKeys]);
  const actions = new Map<string, Exclude<PositionChange, { kind: "add" }>>();
  const added: Extract<PositionChange, { kind: "add" }>[] = [];
  for (const action of positions) {
    const proposed = nextCard(action);
    if (proposed && keys.has(proposed.key)) return undefined;
    if (proposed) keys.add(proposed.key);
    if (action.kind === "add") added.push(action);
    else {
      if (!current.has(action.key) || actions.has(action.key)) return undefined;
      actions.set(action.key, action);
    }
  }
  return { actions, added };
}

type Actions = NonNullable<ReturnType<typeof indexActions>>;

function planCard(card: PlanCard, active: ReadonlySet<string>): ProposedCard {
  const { role, label, estimateGaps: _gaps, covers, paths, schemeChanges, ...rest } = card;
  return { ...rest, after: [...rest.after], commands: [...rest.commands], ...(role === null ? {} : { role }), ...(label === null ? {} : { label }),
    covers: covers?.filter(id => active.has(id)) ?? [], ...(paths === undefined ? {} : { paths: [...paths] }),
    ...(schemeChanges === undefined ? {} : { schemeChanges: [...schemeChanges] }) };
}

function nextPlan(base: ImpactBase, { actions, added }: Actions, requirements: readonly RequirementItem[]) {
  const active = new Set(requirements.map(item => item.id));
  const redirects = new Map([...actions].filter(([, action]) => action.kind !== "compatible")
    .map(([key, action]) => [key, nextKey(action)]));
  const cards = base.plan.flatMap(card => {
    const action = actions.get(card.key);
    if (!action || action.kind === "compatible") return [planCard(card, active)];
    return nextCard(action) ?? [];
  }).concat(added.map(action => action.card));
  // Объединённая карточка ждёт всех, кого ждали прежние; связи внутри объединения и повторы исчезают.
  const joined = mergedCards(base, actions);
  return cards.map(card => {
    const members = joined.get(card.key);
    const moved = (keys: readonly string[]) => keys.flatMap(key => redirects.has(key) ? redirects.get(key) ?? [] : key);
    if (!members) return { ...card, after: [...new Set(moved(card.after))] };
    return { ...card, after: [...new Set([...card.after.filter(key => key === card.key), ...moved([...card.after, ...members.flatMap(one => one.after)]).filter(key => key !== card.key)])] };
  });
}

function interfaceRoots(base: ImpactBase, changes: ChangeProposal["interfaces"]): string[] | undefined {
  const previous = new Map(base.interfaces.map(item => [item.key, item]));
  const selected = new Set<string>();
  const result: string[] = [];
  for (const change of changes) {
    const known = previous.get(change.key);
    const evidenced = change.before === null || known !== undefined
      || (base.design?.includes(change.path) && base.design.includes(change.before) && change.producers.length > 0);
    if (selected.has(change.key) || !evidenced || change.before === change.after) return undefined;
    selected.add(change.key);
    result.push(...known?.producers ?? [], ...known?.consumers ?? [], ...change.producers, ...change.consumers);
  }
  return result;
}

const edgesOf = (cards: readonly Pick<PlanCard, "key" | "after">[]): Edge[] =>
  cards.flatMap(card => card.after.map(from => ({ from, to: card.key })));

function closure(edges: readonly Edge[], roots: readonly string[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const { from, to } of edges) {
    const list = children.get(from);
    if (list) list.push(to);
    else children.set(from, [to]);
  }
  const found = new Set(roots);
  for (const key of found) for (const to of children.get(key) ?? []) found.add(to);
  return found;
}

function position(card: PlanCard, action: ReturnType<Actions["actions"]["get"]>, fact: ImpactWork | undefined): ImpactPosition {
  const parts = { key: card.key, ...(fact ? { fact } : {}) };
  if (!action) return { ...parts, group: "keep", effect: "keep", reason: "Входы и зависимости сохранены" };
  if (action.kind === "compatible") return { ...parts, group: "keep", effect: "retest", reason: action.reason, checks: action.checks };
  if (action.kind === "replace") return { ...parts, group: "rework", effect: fact?.merged === "included" ? "correct" : "replace",
    reason: action.reason, nextKey: action.card.key };
  return { ...parts, group: "remove", effect: action.compensation ? "compensate" : "remove", reason: action.reason,
    ...(nextKey(action) === undefined ? {} : { nextKey: nextKey(action)! }) };
}

/** Ключ новой карточки → прежние, чья работа в неё перешла. */
function mergedCards(base: ImpactBase, actions: Actions["actions"]): Map<string, PlanCard[]> {
  const targets = new Set([...actions.values()].flatMap(action => action.kind === "remove" && action.into !== undefined ? action.into : []));
  const found = new Map<string, PlanCard[]>();
  for (const card of base.plan) {
    const action = actions.get(card.key);
    const into = action && nextKey(action);
    if (into !== undefined && targets.has(into)) found.set(into, [...(found.get(into) ?? []), card]);
  }
  return found;
}

/** Работа переходит только в новую карточку этого же предложения вместе со всеми действующими требованиями и содержательной проверкой. */
function mergeFault(base: ImpactBase, { actions, added }: Actions, active: ReadonlySet<string>) {
  const proposed = new Map([...[...actions.values()].flatMap(action => nextCard(action) ?? []), ...added.map(action => action.card)].map(card => [card.key, card]));
  for (const [into, members] of mergedCards(base, actions)) {
    const target = proposed.get(into);
    const covered: readonly unknown[] = Array.isArray(target?.covers) ? target.covers : [];
    const lost = members.filter(card => !target || card.covers?.some(id => active.has(id) && !covered.includes(id)));
    if (lost.length) return fail("invalid_proposal", lost.map(card => card.key));
    if (members.some(card => card.commands.some(meaningfulCheck)) && !target?.commands?.some(meaningfulCheck)) return fail("meaningful_checks_required", [into]);
  }
}

function removalFault(base: ImpactBase, all: Actions, items: readonly RequirementItem[]) {
  const { actions } = all;
  const active = new Set(items.map(item => item.id));
  const facts = new Map(base.facts.map(fact => [fact.key, fact]));
  for (const card of base.plan) {
    const action = actions.get(card.key);
    if (!action || action.kind === "compatible") continue;
    const merged = facts.get(card.key)?.merged;
    if (merged === "unknown") return fail("unknown_merge", [card.key]);
    if (action.kind === "remove" && merged === "included" && !action.compensation) return fail("compensation_required", [card.key]);
    if (action.kind === "remove" && action.into !== undefined) {
      if (action.compensation) return fail("invalid_proposal", [card.key]);
      continue;
    }
    if (action.kind === "remove" && ((merged === "included") !== !!action.compensation || card.covers?.some(id => active.has(id)))) {
      return fail("invalid_proposal", [card.key]);
    }
  }
  return mergeFault(base, all, active);
}

function impacted(base: ImpactBase, actions: Actions, plan: readonly PlanCard[], changed: ReadonlySet<string>, roots: string[]) {
  const mapped = new Set([...base.plan, ...plan].map(card => card.key));
  const unknown = [...roots, ...base.blocks.flatMap(({ from, to }) => [from, to])].filter(key => !mapped.has(key));
  if (unknown.length) return fail("analysis_incomplete", [...new Set(unknown)]);
  const direct = base.plan.filter(card => card.covers?.some(id => changed.has(id))).map(card => card.key);
  const next = [...actions.actions].filter(([, action]) => action.kind !== "compatible");
  const starts = [...roots, ...direct, ...next.flatMap(([key, action]) => [key, nextKey(action) ?? key]),
    ...actions.added.map(action => action.card.key)];
  const affected = closure([...edgesOf(base.plan), ...edgesOf(plan), ...base.blocks], starts);
  const unreviewed = base.plan.filter(card => affected.has(card.key) && !actions.actions.has(card.key)).map(card => card.key);
  return unreviewed.length ? fail("analysis_incomplete", unreviewed) : undefined;
}

function missingChecks(rows: readonly ImpactPosition[], changed: ReadonlySet<string>) {
  const missing = new Set<string>();
  for (const row of rows) {
    if (row.effect === "keep") continue;
    const commands = row.effect === "retest" ? row.checks : row.replacement?.commands;
    if (commands?.some(meaningfulCheck)) continue;
    for (const id of row.replacement?.covers ?? []) if (changed.has(id)) missing.add(id);
  }
  return [...missing];
}

export function analyzeImpact(base: ImpactBase, raw: unknown): ImpactResult {
  const proposal = ChangeProposal.safeParse(raw);
  if (!proposal.success) return fail("invalid_proposal");
  const { requirements, positions, interfaces, scenarios } = proposal.data;
  const revision = revisedRequirements(base, requirements);
  const actions = indexActions(base, positions);
  const roots = interfaceRoots(base, interfaces);
  if (!revision || !actions || !roots) return fail("invalid_proposal");
  const cards = nextPlan(base, actions, revision.requirements);
  const checked = parsePlan(JSON.stringify({ cards }), { ...base.context,
    requirements: { ...base.context.requirements, ids: revision.requirements.map(item => item.id) } });
  if (!checked.ok) return checked;
  const fault = removalFault(base, actions, revision.requirements) ?? impacted(base, actions, checked.cards, revision.changed, roots);
  if (fault) return fault;
  const actual = new Map(base.facts.map(fact => [fact.key, fact]));
  const next = new Map(checked.cards.map(card => [card.key, card]));
  const rows: ImpactPosition[] = base.plan.map(card => {
    const row = position(card, actions.actions.get(card.key), actual.get(card.key));
    const replacement = next.get(row.nextKey ?? row.key);
    return { ...row, previous: card, ...(replacement ? { replacement } : {}) };
  });
  for (const { card, reason } of actions.added) rows.push({ key: card.key, group: "add", effect: "add", reason, replacement: next.get(card.key)! });
  const missing = missingChecks(rows, revision.changed);
  if (missing.length) return fail("meaningful_checks_required", missing);
  const counts = { keep: 0, rework: 0, add: 0, remove: 0 };
  for (const row of rows) counts[row.group]++;
  return { ok: true, value: { requirements: revision.requirements, changes: revision.changes, plan: checked.cards,
    positions: rows, counts, interfaces, scenarios } };
}
