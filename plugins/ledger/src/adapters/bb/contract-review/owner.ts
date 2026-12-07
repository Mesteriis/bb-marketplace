// The owner's side of the contract review: the tab's view (the current run, the latest assessment with the values put
// back, the reviewer's verdicts, the protocol with the owner's decisions, the comparison with Ledger's data), earlier
// versions, the profile of the contract, decisions (the same decision again changes nothing), the export. Reads write
// nothing; only «просмотрено» is set when the owner opens a ready assessment.
import {
  reviewProfile, reviewSettings, type AssessmentView, type ContractReviewView, type ReviewProfile, type ReviewRun, type ReviewSettings,
  type StoredAssessment,
} from "../../../core/contract-review/contract.ts";
import { unmaskDeep } from "../../../core/contract-review/masking.ts";
import { protocolItems, protocolRows } from "../../../core/contract-review/protocol.ts";
import { reconcile, type LedgerFacts } from "../../../core/contract-review/reconcile.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { memoPdf, memoXlsx, protocolPdf, protocolXlsx, type ProtocolHeader } from "./export.ts";
import { ReviewError, type ContractFile, type ReviewRunner } from "./runner.ts";
import type { ContractReviewStore } from "./store.ts";

/** The other side's role in the protocol's heading. */
const counterpartRoles: Record<ReviewProfile["ownerRole"], string> = { provider: "заказчик", client: "исполнитель", tenant: "арендодатель",
  landlord: "арендатор", other: "контрагент" };

export type ContractFacts = {
  exists(contractId: string): boolean;
  latestFile(contractId: string): ContractFile | null;
  fileName(fileId: string): string | null;
  facts(contractId: string): LedgerFacts;
  defaultProfile(contractId: string): ReviewProfile;
  header(contractId: string): Omit<ProtocolHeader, "date" | "ownerRole" | "counterpartyRole">;
  contracts(): { contractId: string; clientId: string; clientName: string; reference: string }[];
};

export function createReviewOwner(deps: { db: ImportDatabase; store: ContractReviewStore; runner: ReviewRunner; contracts: ContractFacts; now(): Date }) {
  const { store, runner, contracts } = deps;

  function requireContract(contractId: string) {
    if (!contracts.exists(contractId)) throw new ReviewError("not_found", "Договор не найден в реестре.");
  }
  const profileOf = (contractId: string) => store.profile(contractId) ?? contracts.defaultProfile(contractId);
  const runView = (run: ReviewRun) => {
    const { assessor: _assessor, reviewer: _reviewer, ...rest } = runner.shown(run);
    return { ...rest, fileName: contracts.fileName(run.fileId) };
  };

  function assessmentView(stored: StoredAssessment & { seenAt: string | null }): AssessmentView {
    const labels = stored.labels ?? store.text(stored.sha256)?.labels ?? {};
    const verdicts = store.verdicts(stored.id);
    const byItem = Object.fromEntries(verdicts.map(row => [row.itemId, row]));
    const run = store.run(stored.runId);
    const view: AssessmentView = {
      id: stored.id, version: stored.version, createdAt: stored.createdAt, fileName: contracts.fileName(stored.fileId), sha256: stored.sha256,
      model: stored.model, reviewModel: run?.reviewer?.model ?? null, seen: stored.seenAt !== null,
      reviewMissing: run ? runner.shown(run).reviewMissing : true,
      body: stored.body, verdicts, protocol: protocolItems(stored.body, store.decisions(stored.id), byItem),
      discrepancies: reconcile(stored.body, contracts.facts(stored.contractId)),
    };
    // The values behind the labels, for the owner only and only here, on the server.
    return unmaskDeep(view, labels);
  }

  function view(contractId: string): ContractReviewView {
    requireContract(contractId);
    const runs = store.runs(contractId);
    const current = runs[0] ?? null;
    const assessments = store.assessments(contractId);
    // The current assessment is the latest accepted one; a version where every item was refused stays in the list only.
    const latest = assessments.find(row => !row.notAccepted) ?? null;
    const file = contracts.latestFile(contractId);
    const open = current ? runner.isOpen(current) : false;
    const fileDone = !!file && runs.some(row => row.sha256 === file.sha256 && runner.shown(row).status === "done");
    return {
      contractId, file, current: current && runView(current), queuePosition: current ? runner.queuePosition(current.id) : null,
      assessment: latest && assessmentView(latest),
      versions: assessments.map(row => ({ id: row.id, version: row.version, createdAt: row.createdAt, fileName: contracts.fileName(row.fileId),
        notAccepted: row.notAccepted === true })),
      runs: runs.map(runView), profile: profileOf(contractId),
      actions: { assess: !!file && !open && !fileDone && !(current && current.sha256 === file.sha256 && runner.isFailed(current)),
        again: !!file && !open && fileDone, retry: !!file && !open && !!current && current.sha256 === file.sha256 && runner.isFailed(current) },
    };
  }

  function assessmentOf(contractId: string, assessmentId: string) {
    requireContract(contractId);
    const stored = store.assessment(assessmentId);
    if (!stored || stored.contractId !== contractId) throw new ReviewError("not_found", "Оценка не найдена.");
    return stored;
  }

  function start(contractId: string, again: boolean) {
    requireContract(contractId);
    const result = runner.enqueue(contractId, again ? "again" : "manual");
    return { run: runView(result.run), created: result.created };
  }

  function retry(contractId: string) {
    requireContract(contractId);
    const result = runner.enqueue(contractId, "retry");
    return { run: runView(result.run), created: result.created };
  }

  function saveProfile(contractId: string, profile: ReviewProfile) {
    requireContract(contractId);
    const value = reviewProfile.parse(profile);
    const changed = store.saveProfile(contractId, value);
    if (changed) store.record("owner", "contractReview.profile", { contract: contractId });
    return { profile: value, changed };
  }

  function decide(contractId: string, assessmentId: string, itemId: string, state: "include" | "exclude", ownerText: string | null) {
    const stored = assessmentOf(contractId, assessmentId);
    if (!stored.body.disagreements.some(row => row.id === itemId)) throw new ReviewError("not_found", "Пункт протокола не найден.");
    const text = ownerText?.trim() ? ownerText.trim() : null;
    return registryTransaction(deps.db, () => {
      const current = store.decisions(assessmentId).find(row => row.itemId === itemId);
      if ((current?.state ?? "include") === state && (current?.ownerText ?? null) === text) return { changed: false };
      store.putDecision(assessmentId, { itemId, state, ownerText: text, at: deps.now().toISOString() });
      store.record("owner", "contractReview.decide", { contract: contractId, assessment: assessmentId, item: itemId, state, own: text !== null });
      return { changed: true };
    });
  }

  function markSeen(contractId: string, assessmentId: string) {
    assessmentOf(contractId, assessmentId);
    return { changed: store.markSeen(assessmentId) };
  }

  function exportProtocol(contractId: string, assessmentId: string, format: "pdf" | "xlsx") {
    const stored = assessmentOf(contractId, assessmentId);
    const labels = stored.labels ?? store.text(stored.sha256)?.labels ?? {};
    const byItem = Object.fromEntries(store.verdicts(stored.id).map(row => [row.itemId, row]));
    const rows = unmaskDeep(protocolRows(stored.body, store.decisions(stored.id), byItem), labels);
    if (!rows.length) throw new ReviewError("invalid", "В протоколе нет включённых пунктов.");
    const profile = profileOf(contractId);
    const header: ProtocolHeader = { ...contracts.header(contractId), date: deps.now().toISOString().slice(0, 10), ownerRole: profile.ownerRole,
      counterpartyRole: counterpartRoles[profile.ownerRole] };
    const base = `protocol-${contractId}-v${stored.version}`;
    store.record("owner", "contractReview.export", { contract: contractId, assessment: assessmentId, format, rows: rows.length });
    return format === "pdf"
      ? { name: `${base}.pdf`, contentType: "application/pdf", contentBase64: protocolPdf(header, rows).toString("base64") }
      : { name: `${base}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        contentBase64: protocolXlsx(header, rows).toString("base64") };
  }

  /** «Расторжение, продление, изменение условий» as the owner's memo — a file of its own, never inside the protocol. */
  function exportMemo(contractId: string, assessmentId: string, format: "pdf" | "xlsx") {
    const stored = assessmentOf(contractId, assessmentId);
    const labels = stored.labels ?? store.text(stored.sha256)?.labels ?? {};
    const verdicts = Object.fromEntries(store.verdicts(stored.id).map(row => [row.itemId, unmaskDeep(row, labels)]));
    const memo = { section: stored.body.lifecycle ? unmaskDeep(stored.body.lifecycle, labels) : null, verdicts };
    const profile = profileOf(contractId);
    const header: ProtocolHeader = { ...contracts.header(contractId), date: deps.now().toISOString().slice(0, 10), ownerRole: profile.ownerRole,
      counterpartyRole: counterpartRoles[profile.ownerRole] };
    const base = `memo-${contractId}-v${stored.version}`;
    store.record("owner", "contractReview.exportMemo", { contract: contractId, assessment: assessmentId, format });
    return format === "pdf"
      ? { name: `${base}.pdf`, contentType: "application/pdf", contentBase64: memoPdf(header, memo).toString("base64") }
      : { name: `${base}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        contentBase64: memoXlsx(header, memo).toString("base64") };
  }

  function pending() {
    const known = new Map(contracts.contracts().map(row => [row.contractId, row]));
    return { items: store.unseen().flatMap(row => {
      const contract = known.get(row.contractId);
      return contract ? [{ contractId: row.contractId, clientId: contract.clientId, clientName: contract.clientName, reference: contract.reference, version: row.version, createdAt: row.createdAt }] : [];
    }) };
  }

  async function settings() {
    return { settings: store.settings() };
  }
  function saveSettings(value: ReviewSettings) {
    const changed = store.saveSettings(reviewSettings.parse(value));
    if (changed) store.record("owner", "contractReview.settings", {});
    return { settings: store.settings(), changed };
  }

  return { view, version: (contractId: string, assessmentId: string) => assessmentView(assessmentOf(contractId, assessmentId)), start, retry,
    saveProfile, decide, markSeen, exportProtocol, exportMemo, pending, settings, saveSettings };
}

export type ReviewOwner = ReturnType<typeof createReviewOwner>;
