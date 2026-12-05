// The owner's side of the radar: the queue and the decided findings (reads write nothing), decisions (the same one
// again changes nothing), and the life of a rule version along one finding — through the existing preview of «IRPF»,
// with the finding's publication as the basis: a version from a norm in force (temporary if provisional), a final one
// after convalidación (a new version with a higher priority: versions are never rewritten), the end of the versions
// after a repeal (their last day; closed periods never change). Every write needs the preview's confirmation and goes
// in one transaction with the threshold change. Nothing is applied automatically.
import { createHash } from "node:crypto";
import type { RulePreview } from "../../../core/irpf/contract.ts";
import type { LowValueRule, LowValueRuleInput } from "../../../core/irpf/low-value.ts";
import { catalogEntry, ruleCatalog, rulePathOf, versionedRuleOf } from "../../../core/radar/catalog.ts";
import { radarSettings, type FindingView, type RadarRun, type RadarSettings } from "../../../core/radar/contract.ts";
import type { Finding, FindingVersion, Proposal } from "../../../core/radar/model.ts";
import { madridDay } from "../../../core/radar/schedule.ts";
import { fingerprintOf, radarDomains } from "../../../core/radar/sources.ts";
import { legalText, statusLabels } from "../../../core/radar/status.ts";
import { ownerView } from "../../../core/radar/view.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { RadarError, type RadarRunner } from "./runner.ts";
import type { RadarStore } from "./store.ts";
import { applyVisibility, type VisibilityUpdate } from "./visibility.ts";

/** The narrow port of the thresholds of «IRPF». `within` runs inside the threshold's own transaction. */
export interface ThresholdVersions {
  previewRule(rule: LowValueRuleInput): RulePreview;
  saveRule(actor: Actor, rule: LowValueRuleInput, within?: (result: { rule: LowValueRule; changed: boolean }) => void): { rule: LowValueRule; changed: boolean };
  previewEnd(ids: readonly string[], until: string): { ok: boolean; reason: string | null; text: string };
  endRules(actor: Actor, ids: readonly string[], until: string, within?: () => void): void;
  /** The versions in force: the law's and the owner's. */
  versions(): readonly LowValueRule[];
  /** The last day of the closed periods, `null` — none. */
  closedThrough(): string | null;
}
export type Decision = "acknowledge" | "dismiss" | "snooze" | "needs_code_change";

const decisionState = { acknowledge: "accepted", dismiss: "dismissed", snooze: "snoozed", needs_code_change: "needs_code_change" } as const;
/** «Временная (до convalidación): …» — the mark of a version from a provisional norm. */
export const provisionalMark = "Временная";
const stale = "Предпросмотр устарел или не показан: покажите эффект снова.";
const sameRule = (stored: LowValueRule, rule: LowValueRuleInput) => {
  const { id: _id, ...body } = stored;
  return JSON.stringify(body) === JSON.stringify({ ...body, ...rule });
};
/** The words of a source, split as a reader would: the identifier must be one of them, not a part of another. */
const words = (text: string) => text.split(/[\s,;:()«»"'[\]]+/u).filter(Boolean);

/** The search of opportunities as the journal of runs reads it (R2). */
export type OpportunityRuns = { active(): boolean; shown(run: RadarRun): RadarRun;
  proposals(runId: string): { id: string; title: string; state: Proposal["state"]; reason: string | null }[] };

export function createRadarOwner(deps: { db: ImportDatabase; store: RadarStore; runner: RadarRunner; thresholds: ThresholdVersions; now(): Date;
  opportunityRuns: OpportunityRuns;
  /** Gives a radar thread the visibility of «show the threads» in BB's list (`threads.update`). */
  updateVisibility: VisibilityUpdate }) {
  const { store } = deps;
  const today = () => madridDay(deps.now());

  /** The finding's versions against the thresholds in force: one the owner removed in «IRPF» no longer counts. */
  function versionsOf(finding: Finding) {
    const stored = new Map(deps.thresholds.versions().map(row => [row.id, row]));
    return finding.versions.map(row => {
      const rule = stored.get(row.versionId);
      const state = !rule ? "removed" as const : row.ended ? "ended" as const : "active" as const;
      return { versionId: row.versionId, role: row.role, state, at: row.at, until: rule?.until ?? row.ended?.until ?? null,
        unitLimitMinor: rule?.unitLimitMinor ?? null, annualCapMinor: rule?.annualCapMinor ?? null, priority: rule?.priority ?? null };
    });
  }

  function view(finding: Finding): FindingView {
    const path = rulePathOf(finding.impact.rules);
    const versions = versionsOf(finding);
    const own = ownerView(finding, path, today(), versions.filter(row => row.state === "active").map(row => row.role));
    const verdicts = store.proposals().filter(row => row.findingId === finding.id && row.state !== "proposed")
      .map(row => ({ proposalId: row.id, state: row.state, legal: row.finding.legal.status, at: row.at, verdict: row.verdict }));
    return { finding, ...own, path, rule: versionedRuleOf(finding.impact.rules), legalText: legalText(finding.legal), verdicts, versions };
  }

  function found(id: string) {
    const finding = store.finding(id);
    if (!finding) throw new RadarError("not_found", "Находка радара не найдена.");
    return finding;
  }

  function decided(finding: Finding, state: Finding["state"], until: string | null, versionId: string | null, versions = finding.versions): Finding {
    const at = deps.now().toISOString();
    return { ...finding, state, snoozedUntil: state === "snoozed" ? until : null, versions,
      decisions: [...finding.decisions, { state: state as Exclude<Finding["state"], "verified">, at, until: state === "snoozed" ? until : null, versionId }],
      version: finding.version + 1, updatedAt: at };
  }

  /** Valid while the finding, the thresholds in force and the closed periods stay as they were previewed. */
  function confirmation(kind: string, finding: Finding, payload: unknown) {
    return createHash("sha256").update(JSON.stringify([kind, finding.id, finding.version, payload, deps.thresholds.versions(),
      deps.thresholds.closedThrough()])).digest("hex");
  }

  /** Versions made from the finding that still act in the thresholds: not ended, not removed by the owner. */
  const active = (finding: Finding) => {
    const stored = new Set(deps.thresholds.versions().map(row => row.id));
    return finding.versions.filter(row => !row.ended && stored.has(row.versionId));
  };

  /** A version from a finding: a versioned rule, a status that allows it, and the finding's own publication — by its exact
   * identifier — as its basis. */
  function checkRule(finding: Finding, rule: LowValueRuleInput, saving: boolean) {
    const target = versionedRuleOf(finding.impact.rules);
    if (!target) throw new RadarError("invalid", "Это правило зашито в расчёт: нужна правка расчёта, а не версия данных.");
    const allowed = saving ? ["in_force"] : ["published", "in_force"];
    if (!allowed.includes(finding.legal.status)) {
      throw new RadarError("invalid", `Версию правила по статусу «${statusLabels[finding.legal.status]}» ${saving ? "создать" : "показать"} нельзя.`);
    }
    if (rule.setBy !== "owner") throw new RadarError("invalid", "Версия из находки — версия владельца.");
    const own = words(rule.source);
    // Only a publication of the change is a basis: the consolidated text of the law is not.
    if (!finding.sources.some(source => fingerprintOf(source) !== null && own.includes(source.publicationId))) {
      throw new RadarError("invalid", "Источник версии должен называть публикацию находки её точным идентификатором.");
    }
    return target;
  }

  /** The role the next version takes, or why none may be made now. */
  function nextRole(finding: Finding, rule: LowValueRuleInput): FindingVersion["role"] {
    const current = active(finding);
    const marked = rule.source.startsWith(provisionalMark);
    if (!current.length) {
      if (finding.legal.provisional && !marked) throw new RadarError("invalid", `Норма действует временно: источник версии начинается с «${provisionalMark}».`);
      if (!finding.legal.provisional && marked) throw new RadarError("invalid", `Норма действует окончательно: источник без пометки «${provisionalMark}».`);
      return finding.legal.provisional ? "provisional" : "created";
    }
    const finalizable = !finding.legal.provisional && current.every(row => row.role === "provisional");
    if (!finalizable) throw new RadarError("conflict", "Версия по этой находке уже создана.");
    if (marked) throw new RadarError("invalid", `Окончательная версия — без пометки «${provisionalMark}».`);
    const temporary = deps.thresholds.versions().filter(row => current.some(item => item.versionId === row.id));
    const top = Math.max(...temporary.map(row => row.priority));
    if (rule.priority <= top) throw new RadarError("invalid", `Окончательная версия заменяет временную: приоритет больше ${top}.`);
    return "final";
  }

  return {
    findings() {
      const views = store.findings().map(view);
      return { queue: views.filter(row => row.queued), decided: views.filter(row => !row.queued) };
    },
    finding: (id: string) => view(found(id)),

    decide(actor: Actor, id: string, decision: Decision, until: string | null) {
      return registryTransaction(deps.db, () => {
        const finding = found(id);
        const current = view(finding);
        const state = decisionState[decision];
        if (decision === "snooze" && (!until || until <= today())) throw new RadarError("invalid", "Отложить можно до дня позже сегодняшнего.");
        if (current.state === state && (decision !== "snooze" || finding.snoozedUntil === until)) return { finding: current, changed: false };
        if (!current.actions.includes(decision)) {
          throw new RadarError("invalid", `Действие недоступно для статуса «${legalText(finding.legal)}».`);
        }
        const next = decided(finding, state, decision === "snooze" ? until : null, null);
        store.putFinding(next);
        store.record(actor.id, "radar.decide", { id, decision, until });
        return { finding: view(next), changed: true };
      });
    },

    previewRule(id: string, rule: LowValueRuleInput) {
      const finding = found(id);
      checkRule(finding, rule, false);
      return { ...deps.thresholds.previewRule(rule), confirmation: confirmation("rule", finding, rule) };
    },

    saveRule(actor: Actor, id: string, rule: LowValueRuleInput, token: string) {
      const finding = found(id);
      const target = checkRule(finding, rule, true);
      const linked = deps.thresholds.versions().find(row => finding.versions.some(item => item.versionId === row.id) && sameRule(row, rule));
      if (linked) return { finding: view(finding), versionId: linked.id, changed: false };
      const role = nextRole(finding, rule);
      if (token !== confirmation("rule", finding, rule)) throw new RadarError("invalid", stale);
      let next = finding;
      const saved = deps.thresholds.saveRule(actor, rule, result => {
        const at = deps.now().toISOString();
        next = decided(finding, "rule_created", null, result.rule.id,
          [...finding.versions, { rule: target, versionId: result.rule.id, role, at, ended: null }]);
        store.putFinding(next);
        store.record(actor.id, "radar.saveRule", { id, versionId: result.rule.id, role });
      });
      return { finding: view(next), versionId: saved.rule.id, changed: true };
    },

    previewEnd(id: string, until: string) {
      const finding = found(id);
      const ids = active(finding).map(row => row.versionId);
      if (finding.legal.status !== "repealed_or_replaced") throw new RadarError("invalid", "Окончание версии — только по отменённой или заменённой норме.");
      if (!ids.length) throw new RadarError("invalid", "По этой находке нет действующих версий правила.");
      return { ...deps.thresholds.previewEnd(ids, until), versions: ids, confirmation: confirmation("end", finding, until) };
    },

    endRule(actor: Actor, id: string, until: string, token: string) {
      const finding = found(id);
      if (finding.legal.status !== "repealed_or_replaced") throw new RadarError("invalid", "Окончание версии — только по отменённой или заменённой норме.");
      const ids = active(finding).map(row => row.versionId);
      if (!ids.length) {
        const ended = finding.versions.filter(row => row.ended);
        if (ended.length && ended.every(row => row.ended?.until === until)) return { finding: view(finding), changed: false };
        throw new RadarError("invalid", "По этой находке нет действующих версий правила.");
      }
      if (token !== confirmation("end", finding, until)) throw new RadarError("invalid", stale);
      let next = finding;
      deps.thresholds.endRules(actor, ids, until, () => {
        const at = deps.now().toISOString();
        next = decided(finding, "rule_created", null, null, finding.versions.map(row => ids.includes(row.versionId) ? { ...row, ended: { until, at } } : row));
        store.putFinding(next);
        store.record(actor.id, "radar.endRule", { id, versions: ids, until });
      });
      return { finding: view(next), changed: true };
    },

    async runs(projects: () => Promise<{ id: string; name: string }[]>) {
      const list = await projects().catch(() => []);
      const runs = store.runs(20).map(run => run.kind === "opportunity"
        ? { ...deps.opportunityRuns.shown(run), proposals: deps.opportunityRuns.proposals(run.id).map(row => ({ ...row, legal: null })) }
        : { ...deps.runner.shown(run), proposals: store.proposals(run.id)
          .map(row => ({ id: row.id, title: row.finding.title, state: row.state, legal: row.finding.legal.status, reason: row.reason })) });
      const settings = store.settings();
      return { runs, active: deps.runner.active(), opportunityActive: deps.opportunityRuns.active(), settings, domains: [...radarDomains, ...settings.domains],
        catalog: ruleCatalog(deps.thresholds.versions()), projects: list };
    },

    async saveSettings(actor: Actor, value: RadarSettings) {
      // The main chat is Ledger's to set: a saved form never moves it.
      const before = store.settings();
      const settings = radarSettings.parse({ ...value, mainThreadId: before.mainThreadId });
      const stored = store.saveSettings(settings);
      if (stored) store.record(actor.id, "radar.saveSettings", { ...settings, projectId: settings.projectId ? "set" : null });
      // «Show the threads» switched: the existing radar threads take it too.
      const visibility = settings.showThreads !== before.showThreads
        ? await applyVisibility(store, settings.showThreads ? "visible" : "hidden", deps.updateVisibility) : null;
      if (visibility) store.record(actor.id, "radar.threadsVisibility", { visible: settings.showThreads, ...visibility });
      return { settings, changed: stored, visibility };
    },
    catalogEntry,
  };
}

export type RadarOwner = ReturnType<typeof createRadarOwner>;
