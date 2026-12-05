// The owner's side of the radar: the queue and the decided findings (reads write nothing), decisions (the same one
// again changes nothing), and the way from a finding to a threshold version — through the existing preview of
// «IRPF», with the finding as the basis. Nothing is applied automatically; closed periods are kept by the thresholds.
import type { RulePreview } from "../../../core/irpf/contract.ts";
import type { LowValueRule, LowValueRuleInput } from "../../../core/irpf/low-value.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { catalogEntry, ruleCatalog, rulePathOf, versionedRuleOf } from "../../../core/radar/catalog.ts";
import { radarSettings, type FindingView, type RadarSettings } from "../../../core/radar/contract.ts";
import type { Finding } from "../../../core/radar/model.ts";
import { madridDay } from "../../../core/radar/schedule.ts";
import { radarDomains } from "../../../core/radar/sources.ts";
import { legalText, statusLabels } from "../../../core/radar/status.ts";
import { ownerView } from "../../../core/radar/view.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { RadarError, type RadarRunner } from "./runner.ts";
import type { RadarStore } from "./store.ts";

/** The narrow port of the thresholds of «IRPF». */
export interface ThresholdVersions {
  previewRule(rule: LowValueRuleInput): RulePreview;
  saveRule(actor: Actor, rule: LowValueRuleInput): { rule: LowValueRule; changed: boolean };
  /** The versions in force: the law's and the owner's. */
  versions(): readonly LowValueRule[];
}
export type Decision = "acknowledge" | "dismiss" | "snooze" | "needs_code_change";

const decisionState = { acknowledge: "accepted", dismiss: "dismissed", snooze: "snoozed", needs_code_change: "needs_code_change" } as const;
/** «Временная (до convalidación): …» — the mark of a version from a provisional norm. */
export const provisionalMark = "Временная";

export function createRadarOwner(deps: { db: ImportDatabase; store: RadarStore; runner: RadarRunner; thresholds: ThresholdVersions; now(): Date }) {
  const { store } = deps;
  const today = () => madridDay(deps.now());

  function view(finding: Finding): FindingView {
    const path = rulePathOf(finding.impact.rules);
    const own = ownerView(finding, path, today());
    const verdicts = store.proposals().filter(row => row.findingId === finding.id && row.state !== "proposed")
      .map(row => ({ proposalId: row.id, state: row.state, legal: row.finding.legal.status, at: row.at, verdict: row.verdict }));
    return { finding, ...own, path, rule: versionedRuleOf(finding.impact.rules), legalText: legalText(finding.legal), verdicts };
  }

  function found(id: string) {
    const finding = store.finding(id);
    if (!finding) throw new RadarError("not_found", "Находка радара не найдена.");
    return finding;
  }

  function changed(finding: Finding, state: Finding["state"], until: string | null, ruleRef: Finding["ruleRef"]): Finding {
    const at = deps.now().toISOString();
    return { ...finding, state, snoozedUntil: state === "snoozed" ? until : null, ruleRef: ruleRef ?? finding.ruleRef,
      decisions: [...finding.decisions, { state: state as Exclude<Finding["state"], "verified">, at, until: state === "snoozed" ? until : null, ruleRef }],
      version: finding.version + 1, updatedAt: at };
  }

  /** A version from a finding: a versioned rule, a status that allows it, and the finding's publication as its basis. */
  function checkRule(finding: Finding, rule: LowValueRuleInput, saving: boolean) {
    const target = versionedRuleOf(finding.impact.rules);
    if (!target) throw new RadarError("invalid", "Это правило зашито в расчёт: нужна правка расчёта, а не версия данных.");
    const allowed = saving ? ["in_force", "repealed_or_replaced"] : ["published", "in_force", "repealed_or_replaced"];
    if (!allowed.includes(finding.legal.status)) {
      throw new RadarError("invalid", `Версию правила по статусу «${statusLabels[finding.legal.status]}» ${saving ? "создать" : "показать"} нельзя.`);
    }
    if (rule.setBy !== "owner") throw new RadarError("invalid", "Версия из находки — версия владельца.");
    if (!finding.sources.some(source => rule.source.includes(source.publicationId))) {
      throw new RadarError("invalid", "Источник версии должен ссылаться на публикацию находки.");
    }
    if (finding.legal.provisional && !rule.source.startsWith(provisionalMark)) {
      throw new RadarError("invalid", `Норма действует временно: источник версии начинается с «${provisionalMark}».`);
    }
    return target;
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
        const next = changed(finding, state, decision === "snooze" ? until : null, null);
        store.putFinding(next);
        store.record(actor.id, "radar.decide", { id, decision, until });
        return { finding: view(next), changed: true };
      });
    },

    previewRule(id: string, rule: LowValueRuleInput) {
      const finding = found(id);
      checkRule(finding, rule, false);
      return deps.thresholds.previewRule(rule);
    },

    saveRule(actor: Actor, id: string, rule: LowValueRuleInput) {
      const finding = found(id);
      const target = checkRule(finding, rule, true);
      if (finding.ruleRef) {
        // A repeat of the same version changes nothing; another one from the same finding is refused.
        const existing = deps.thresholds.versions().find(row => row.id === finding.ruleRef!.versionId);
        const { id: _id, ...body } = existing ?? { id: "" };
        if (existing && JSON.stringify(body) === JSON.stringify({ ...body, ...rule })) {
          return { finding: view(finding), versionId: existing.id, changed: false };
        }
        throw new RadarError("conflict", "Версия по этой находке уже создана.");
      }
      const saved = deps.thresholds.saveRule(actor, rule);
      return registryTransaction(deps.db, () => {
        const next = changed(found(id), "rule_created", null, { rule: target, versionId: saved.rule.id, provisional: finding.legal.provisional });
        store.putFinding(next);
        store.record(actor.id, "radar.saveRule", { id, versionId: saved.rule.id, provisional: finding.legal.provisional });
        return { finding: view(next), versionId: saved.rule.id, changed: true };
      });
    },

    runs() {
      const runs = store.runs(20).map(run => ({ ...deps.runner.shown(run), proposals: store.proposals(run.id)
        .map(row => ({ id: row.id, title: row.finding.title, state: row.state, legal: row.finding.legal.status, reason: row.reason })) }));
      return { runs, active: deps.runner.active(), settings: store.settings(), domains: [...radarDomains], catalog: ruleCatalog() };
    },

    saveSettings(actor: Actor, value: RadarSettings) {
      const settings = radarSettings.parse(value);
      const stored = store.saveSettings(settings);
      if (stored) store.record(actor.id, "radar.saveSettings", { ...settings, projectId: settings.projectId ? "set" : null });
      return { settings, changed: stored };
    },
    catalogEntry,
  };
}

export type RadarOwner = ReturnType<typeof createRadarOwner>;
