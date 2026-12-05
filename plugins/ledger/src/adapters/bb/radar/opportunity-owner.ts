// The owner's side of the opportunities: the questionnaire with the preview of what the agent will see, the queue, in
// work, missed and decided (conditions matched against today's profile; reads write nothing), and the owner's word — take
// it in work, it does not fit (a reason from the list; the note stays here), snooze, filed, back to the queue, the
// checklist of documents. The same word again changes nothing. Ledger never files anything.
import type { FamilyStatusReader } from "../../../core/irpf/family.ts";
import { matchConditions, opportunityMatch } from "../../../core/radar/match.ts";
import type { OpportunityView, QuestionnaireView } from "../../../core/radar/opportunity-contract.ts";
import { actionState, opportunityActions, opportunityPlace, type OpportunityAction } from "../../../core/radar/opportunity-flow.ts";
import { currentPeriod, currentWindow, recheckDue, superseding } from "../../../core/radar/opportunity-window.ts";
import type { DeclineReason, DeclineScope, Opportunity } from "../../../core/radar/opportunity.ts";
import { agentProfile, matchFacts, type AgentProfile, type MatchFacts, type RadarCalculations } from "../../../core/radar/profile.ts";
import { emptyQuestionnaire, questionnaire as questionnaireSchema, type Questionnaire } from "../../../core/radar/questionnaire.ts";
import { madridDay } from "../../../core/radar/schedule.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { OpportunityStore } from "./opportunity-store.ts";
import { RadarError } from "./run-core.ts";
import type { RadarStore } from "./store.ts";

/** A monthly regular payment of «Подписки» the rent may be read from. */
export type RentPayment = { id: string; title: string; expectedMinor: string; currency: string };
export type ProfileSourceDeps = {
  opportunities: OpportunityStore; family: FamilyStatusReader;
  /** The figures of the calculations; a failure reads as «not counted». */
  calculations(): Promise<RadarCalculations>;
  payments(): Promise<RentPayment[]>;
  now(): Date;
};

const unread = (year: number) => ({ year, figures: null, reason: `${year}: расчёт года не прочитан`, article93: false, taxResidence: null,
  jointFiling: null });
const uncounted = (year: number): RadarCalculations => ({ activity: null, vatRegime: null, previous: unread(year - 1), current: unread(year) });

/** The anonymized profile of today, from the questionnaire, the family questionnaire and the calculations. */
export function createProfileSource(deps: ProfileSourceDeps) {
  async function build(form: Questionnaire) {
    const today = madridDay(deps.now());
    const calculations = await deps.calculations().catch(() => uncounted(Number(today.slice(0, 4))));
    const payments = await deps.payments().catch(() => []);
    const rent = form.housing.subscriptionId ? payments.find(row => row.id === form.housing.subscriptionId) ?? null : null;
    const family = deps.family.familyStatus();
    return { family, payments, profile: agentProfile({ questionnaire: form, family, calculations, rentMonthlyMinor: rent?.expectedMinor ?? null, today }),
      facts: matchFacts(form, family, today) };
  }
  return {
    /** The monthly regular payments the rent may be read from. */
    payments: () => deps.payments().catch(() => [] as RentPayment[]),
    profile: async (): Promise<AgentProfile> => (await build(deps.opportunities.questionnaire() ?? emptyQuestionnaire)).profile,
    /** The profile and the owner's own facts conditions are matched with. */
    matching: async () => {
      const built = await build(deps.opportunities.questionnaire() ?? emptyQuestionnaire);
      return { profile: built.profile, facts: built.facts };
    },
    async view(): Promise<Omit<QuestionnaireView, "task">> {
      const stored = deps.opportunities.questionnaire();
      const form = stored ?? emptyQuestionnaire;
      const { facts: _facts, ...built } = await build(form);
      return { questionnaire: form, stored: stored !== null, ...built };
    },
  };
}
export type ProfileSource = ReturnType<typeof createProfileSource>;

export function createOpportunityOwner(deps: { db: ImportDatabase; store: RadarStore; opportunities: OpportunityStore; profiles: ProfileSource;
  now(): Date;
  /** The researcher's whole task as it would go now (the owner's preview). */
  task(): Promise<string> }) {
  const { opportunities, store } = deps;
  const today = () => madridDay(deps.now());

  function view(row: Opportunity, profile: AgentProfile, facts: MatchFacts, all: readonly Opportunity[]): OpportunityView {
    const day = today();
    const matches = matchConditions(row.conditions, profile, facts);
    const superseded = superseding(row, all);
    const successor = all.filter(item => item.previous === row.id && item.window.from !== null).at(0);
    const next = successor ? { from: successor.window.from!, until: successor.window.until, estimated: false, opportunityId: successor.id }
      : row.nextWindow ? { ...row.nextWindow, opportunityId: null } : null;
    const verdicts = opportunities.proposals().filter(item => item.opportunityId === row.id)
      .map(item => ({ proposalId: item.id, state: item.state, at: item.at, verdict: item.verdict }));
    const place = opportunityPlace(row, day, superseded);
    return { opportunity: row, place, matches, match: opportunityMatch(row, matches), actions: opportunityActions(row, day, superseded), next,
      recheck: !superseded && place !== "decided" && recheckDue(row, day), verdicts };
  }

  function found(id: string) {
    const row = opportunities.opportunity(id);
    if (!row) throw new RadarError("not_found", "Возможность не найдена.");
    return row;
  }
  async function shown(row: Opportunity) {
    const { profile, facts } = await deps.profiles.matching();
    return view(row, profile, facts, opportunities.opportunities());
  }

  return {
    async lists() {
      const { profile, facts } = await deps.profiles.matching();
      const all = opportunities.opportunities();
      const views = all.map(row => view(row, profile, facts, all));
      // The nearest deadline first in the queue and in work.
      const byDeadline = (a: OpportunityView, b: OpportunityView) => (a.opportunity.window.until ?? "9999").localeCompare(b.opportunity.window.until ?? "9999");
      return { queue: views.filter(row => row.place === "queue").sort(byDeadline), inProgress: views.filter(row => row.place === "in_progress").sort(byDeadline),
        missed: views.filter(row => row.place === "missed"), decided: views.filter(row => row.place === "decided") };
    },
    one: (id: string) => shown(found(id)),

    async decide(actor: Actor, id: string, decision: OpportunityAction, until: string | null, reason: DeclineReason | null, note: string | null,
      scope: DeclineScope | null = null, filedOn: string | null = null) {
      const day = today();
      let warning: string | null = null;
      const result = registryTransaction(deps.db, () => {
        const row = found(id);
        const state = actionState[decision];
        if (decision === "snooze" && (!until || until <= day)) throw new RadarError("invalid", "Отложить можно до дня позже сегодняшнего.");
        if (decision === "dismiss" && !reason) throw new RadarError("invalid", "Выберите причину «Не подходит».");
        const text = note?.trim().slice(0, 500) ?? "";
        const kind = scope ?? "this_time";
        const filed = filedOn ?? day;
        if (decision === "filed" && filed > day) throw new RadarError("invalid", "Дата подачи не может быть позже сегодняшней.");
        const same = row.state === state && (decision !== "snooze" || row.snoozedUntil === until)
          && (decision !== "dismiss" || (row.dismissal?.reason === reason && row.dismissal.note === text && row.dismissal.scope === kind));
        if (same) return { row, changed: false };
        if (!opportunityActions(row, day, superseding(row, opportunities.opportunities())).includes(decision)) throw new RadarError("invalid", "Действие недоступно для этой возможности сейчас.");
        const at = deps.now().toISOString();
        // Filed during a recheck: for the expected window and its period, and the warning compares with that window.
        const { estimated: _estimated, ...acting } = currentWindow(row, day);
        if (decision === "filed" && acting.until !== null && filed > acting.until) {
          warning = `Подано ${filed.split("-").reverse().join(".")}, позже окна подачи (до ${acting.until.split("-").reverse().join(".")}): проверьте, примут ли заявку.`;
        }
        const next: Opportunity = { ...row, state, snoozedUntil: decision === "snooze" ? until : null,
          filedOn: decision === "filed" ? filed : row.filedOn,
          filedFor: decision === "filed" ? { period: currentPeriod(row, day), window: acting } : row.filedFor,
          dismissal: decision === "dismiss" ? { reason: reason!, scope: kind, note: text } : decision === "reopen" ? null : row.dismissal,
          decisions: [...row.decisions, { state, at, until: decision === "snooze" ? until : null, reason: decision === "dismiss" ? reason : null }],
          version: row.version + 1, updatedAt: at };
        opportunities.putOpportunity(next);
        store.record(actor.id, "radar.decideOpportunity", { id, decision, until, reason, scope: decision === "dismiss" ? kind : null });
        return { row: next, changed: true };
      });
      return { opportunity: await shown(result.row), changed: result.changed, warning: result.changed ? warning : null };
    },

    async checkDocument(actor: Actor, id: string, index: number, done: boolean) {
      const result = registryTransaction(deps.db, () => {
        const row = found(id);
        if (opportunityPlace(row, today(), superseding(row, opportunities.opportunities())) !== "in_progress") throw new RadarError("invalid", "Чек-лист ведётся для возможности в работе.");
        if (index >= row.documents.length) throw new RadarError("invalid", "Такого документа в списке нет.");
        if (row.checklist[index] === done) return { row, changed: false };
        const at = deps.now().toISOString();
        const next: Opportunity = { ...row, checklist: row.documents.map((_, item) => item === index ? done : row.checklist[item] ?? false),
          version: row.version + 1, updatedAt: at };
        opportunities.putOpportunity(next);
        store.record(actor.id, "radar.checkDocument", { id, index, done });
        return { row: next, changed: true };
      });
      return { opportunity: await shown(result.row), changed: result.changed };
    },

    questionnaire: async () => ({ ...await deps.profiles.view(), task: await deps.task() }),

    async saveQuestionnaire(actor: Actor, value: Questionnaire) {
      const form = questionnaireSchema.parse(value);
      // The rent is read only from a regular payment that exists.
      if (form.housing.subscriptionId !== null && !(await deps.profiles.payments()).some(row => row.id === form.housing.subscriptionId)) {
        throw new RadarError("invalid", "Регулярный платёж для аренды не найден: выберите из списка.");
      }
      const changed = opportunities.saveQuestionnaire(form, deps.now().toISOString());
      // Only that it changed: the answers stay in their own table.
      if (changed) store.record(actor.id, "radar.saveQuestionnaire", {});
      return { questionnaire: form, changed };
    },
  };
}

export type OpportunityOwner = ReturnType<typeof createOpportunityOwner>;
