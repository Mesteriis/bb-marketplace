// The owner's side of the quick actions: the packages of a contract with the values put back, the form's deadlines, the
// start (the same inputs again change nothing), the files, the deadlines in «Обзор» and the one push a week before the
// last day to send the notice (journalled, never repeated once delivered). Reads write nothing.
import { actionLabels, ownerGrounds, type ActionKind } from "../../../core/contract-review/actions.ts";
import type { ActionForm } from "../../../core/contract-review/package.ts";
import {
  packageState, packageStateLabels, packageTitle, type ActionReminder, type PackageRun, type PackageRunView, type PackageView,
} from "../../../core/contract-review/package-run.ts";
import { unmaskDeep, type MaskLabels } from "../../../core/contract-review/masking.ts";
import type { ContractFacts } from "../contract-review/owner.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { ReviewError } from "../contract-review/runner.ts";
import type { ContractReviewStore } from "../contract-review/store.ts";
import { packageFile } from "./export.ts";
import type { ActionRunner } from "./runner.ts";
import type { ContractActionStore } from "./store.ts";

/** A push is sent once the last day to send the notice is this close. */
export const reminderDays = 7;
const dayMs = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs);
const shown = (day: string) => day.split("-").reverse().join(".");

export function createActionOwner(deps: { store: ContractActionStore; reviews: ContractReviewStore; runner: ActionRunner; contracts: ContractFacts;
  push?(message: { title: string; body: string }): Promise<void>; now(): Date }) {
  const { store, reviews, runner, contracts } = deps;
  /** The plugin's day (Europe/Madrid), not UTC (review 1, point 1). */
  const today = () => ledgerDay(deps.now());

  function requireContract(contractId: string) {
    if (!contracts.exists(contractId)) throw new ReviewError("not_found", "Договор не найден в реестре.");
  }
  const labelsOf = (assessmentId: string): MaskLabels => {
    const stored = reviews.assessment(assessmentId);
    return stored ? stored.labels ?? reviews.text(stored.sha256)?.labels ?? {} : {};
  };
  function runView(run: PackageRun): PackageRunView {
    const { drafter: _drafter, reviewer: _reviewer, key: _key, ...rest } = runner.shown(run);
    const state = packageState(rest);
    return { ...rest, state, stateLabel: packageStateLabels[state], title: packageTitle(run.form.kind) };
  }
  function packageView(packageId: string, run: PackageRun): PackageView | null {
    const stored = store.package(packageId);
    if (!stored) return null;
    // The values behind the labels, for the owner only and only here, on the server.
    return unmaskDeep({ ...stored, verdicts: store.verdicts(stored.id), reviewModel: run.reviewer?.model ?? null }, labelsOf(stored.assessmentId));
  }

  return {
    view(contractId: string) {
      requireContract(contractId);
      return { items: store.runs(contractId).map(run => ({ run: runView(run), package: run.packageId ? packageView(run.packageId, run) : null })) };
    },
    preview(contractId: string, assessmentId: string, form: ActionForm) {
      requireContract(contractId);
      const deadlines = runner.preview(contractId, assessmentId, form);
      const section = reviews.assessment(assessmentId)!.body.lifecycle!;
      return { deadlines, grounds: form.kind === "terminate" ? ownerGrounds(section) : [] };
    },
    async start(contractId: string, assessmentId: string, form: ActionForm) {
      requireContract(contractId);
      // The deadlines are computed first: an assessment without the section is refused there with its own words.
      runner.preview(contractId, assessmentId, form);
      const grounds: ActionForm["ground"][] = form.kind === "terminate" ? ownerGrounds(reviews.assessment(assessmentId)!.body.lifecycle!).map(row => row.kind) : [null];
      if (!grounds.includes(form.ground)) throw new ReviewError("invalid", form.kind === "terminate"
        ? "Такого основания договор вам не даёт: выберите из предложенных." : "Основание указывается только для расторжения.");
      const { run, created } = await runner.enqueue(contractId, assessmentId, form);
      return { run: runView(run), created };
    },
    exportPackage(contractId: string, packageId: string, format: "docx" | "pdf" | "zip") {
      requireContract(contractId);
      const stored = store.package(packageId);
      if (!stored || stored.contractId !== contractId) throw new ReviewError("not_found", "Комплект не найден у этого договора.");
      const labels = labelsOf(stored.assessmentId);
      const file = packageFile(contracts.header(contractId), unmaskDeep(stored, labels), unmaskDeep(store.verdicts(stored.id), labels), format);
      store.record("owner", "contractAction.export", { contract: contractId, package: packageId, format });
      return { name: file.name, contentType: file.contentType, contentBase64: file.bytes.toString("base64") };
    },
    /** «Обзор»: the latest package of each contract and action whose last day to send is today or ahead. */
    pending(): { items: ActionReminder[] } {
      const known = new Map(contracts.contracts().map(row => [row.contractId, row]));
      const seen = new Set<string>();
      const items: ActionReminder[] = [];
      for (const run of store.withDeadline(today())) {
        const contract = known.get(run.contractId);
        const key = `${run.contractId}:${run.form.kind}`;
        if (!contract || seen.has(key)) continue;
        seen.add(key);
        const lastSendDay = run.deadlines.lastSendDay!;
        items.push({ contractId: run.contractId, clientId: contract.clientId, clientName: contract.clientName, reference: contract.reference, runId: run.id, kind: run.form.kind,
          label: actionLabels[run.form.kind], lastSendDay, daysLeft: daysBetween(today(), lastSendDay), state: packageState(runner.shown(run)) });
      }
      return { items };
    },
    /** One push per package when its last day to send is ≤ 7 days away; a delivered push is never repeated. */
    async remind() {
      if (!deps.push) return 0;
      let sent = 0;
      // Only a contract still in the registry (review 1, point 3).
      const known = new Map(contracts.contracts().map(row => [row.contractId, row]));
      for (const run of store.withDeadline(today())) {
        if (run.pushedAt || !known.has(run.contractId)) continue;
        const daysLeft = daysBetween(today(), run.deadlines.lastSendDay!);
        if (daysLeft > reminderDays) continue;
        const reference = known.get(run.contractId)!.reference;
        const when = daysLeft === 0 ? "сегодня" : `через ${daysLeft} дн.`;
        try {
          await deps.push({ title: `Ledger: последний день отправки уведомления ${when}`,
            body: `${reference} · ${actionLabels[run.form.kind as ActionKind]}: отправить не позже ${shown(run.deadlines.lastSendDay!)}. Ledger ничего не отправляет сам.` });
          const latest = store.run(run.id) ?? run;
          store.putRun({ ...latest, pushedAt: deps.now().toISOString() });
          store.record("contract-actions", "contractAction.push", { run: run.id, contract: run.contractId, daysLeft });
          sent += 1;
        } catch {
          store.record("contract-actions", "contractAction.pushFailed", { run: run.id, contract: run.contractId, daysLeft });
        }
      }
      return sent;
    },
  };
}

export type ActionOwner = ReturnType<typeof createActionOwner>;
