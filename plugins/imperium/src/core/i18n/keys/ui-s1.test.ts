import { describe, expect, it } from "vitest";
import { UI_S1_KEYS } from "./ui-s1.ts";

// Литерал переписан по карточке P4-14 и D937; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "s1.team.executorTitle",
  "s1.team.reviewerTitle",
  "s1.team.working",
  "s1.team.ownerCheck",
  "s1.launch.info",
  "s1.launch.fullWarning",
  "s1.team.executors", "s1.team.reviewers", "s1.team.invalidExecutors", "s1.team.invalidReviewers",
  "s1.team.live", "s1.team.liveUnknown", "s1.team.default", "s1.team.reviewer",
  "s1.team.lessExecutors", "s1.team.moreExecutors", "s1.team.lessReviewers", "s1.team.moreReviewers",
  "s1.team.setOne", "s1.team.setOneExecutors", "s1.team.setOneReviewers", "s1.team.failed", "s1.team.confirmTitle", "s1.team.changeExecutors",
  "s1.team.changeReviewers", "s1.invalidValue", "s1.team.conflict",
  "s1.mode.acceptEdits", "s1.mode.auto", "s1.mode.full", "s1.mode.invalid",
  "s1.mode.name.acceptEdits", "s1.mode.name.auto", "s1.mode.name.full",
  "s1.projects.count", "s1.projects.none", "s1.projects.invalid", "s1.projects.unbound", "s1.projects.failed",
  "s1.provider.yes", "s1.provider.no", "s1.provider.invalid",
  "s1.launch.settings", "s1.launch.title", "s1.launch.mode", "s1.launch.projects", "s1.launch.noProjects",
  "s1.launch.attest", "s1.launch.attestNote", "s1.launch.next", "s1.launch.changeMode", "s1.launch.changeProjects",
  "s1.launch.attestOn", "s1.launch.attestOff", "s1.launch.conflict",
  "s1.confirm", "s1.sending", "s1.pending", "s1.saved", "s1.unconfirmed", "s1.notSent", "s1.refused", "s1.refused.unknown",
  "s1.spend", "s1.spend.none", "s1.gate.open", "s1.gate.closed", "s1.gate.unnamed", "s1.gate.none",
  "s1.state.unconnected", "s1.state.unknown", "s1.state.starting", "s1.state.failed", "s1.state.reconcile",
  "s1.state.journal", "s1.state.safe", "s1.state.readOnly", "s1.state.held",
  "s1.verdict.checking", "s1.verdict.chooseTask", "s1.verdict.running", "s1.verdict.stopped", "s1.verdict.accepted",
  "s1.why.starting", "s1.why.failed", "s1.why.journal", "s1.why.reconcile", "s1.why.safe", "s1.why.readOnly",
  "s1.why.held", "s1.why.unconnected", "s1.why.unknown", "s1.why.team", "s1.why.limit", "s1.why.full",
  "s1.why.live", "s1.why.mode", "s1.why.projectsInvalid", "s1.why.noProjects", "s1.why.providersInvalid",
  "s1.why.provider", "s1.why.gate", "s1.confirming",
  "s1.freeze.button", "s1.freeze.title", "s1.freeze.text", "s1.freeze.confirm", "s1.freeze.done", "s1.freeze.unread", "s1.thaw.node", "s1.thaw.project", "s1.thaw.campaign", "s1.thaw.button", "s1.thaw.title", "s1.thaw.text", "s1.hold.title", "s1.hold.counts", "s1.hold.empty", "s1.hold.hash", "s1.hold.more", "s1.hold.release", "s1.hold.open", "s1.hold.notAdmitted", "s1.hold.notReady", "s1.hold.ownerClosed", "s1.release.title", "s1.release.projects", "s1.release.host", "s1.release.hostUnchecked", "s1.release.noHost", "s1.release.model", "s1.release.draftModel", "s1.release.noAgents", "s1.release.heldBlocks", "s1.release.unread", "s1.release.risk",
  // Кнопка шага, критерии и формы (T1511).
  "s1.step.analyze", "s1.step.criterion", "s1.step.ready", "s1.step.assign", "s1.step.launch", "s1.step.check",
  "s1.step.verify", "s1.step.accept", "s1.step.recheck", "s1.step.working", "s1.step.silent", "s1.step.threadFailed", "s1.step.prepareRelaunch", "s1.step.openThread", "s1.step.host", "s1.step.unread",
  "s1.step.sending", "s1.step.sent", "s1.step.pending", "s1.step.conflict", "s1.step.unconfirmed",
  "s1.step.reason.snapshot_unavailable",
  "s1.step.reason.previous_thread_alive", "s1.step.reason.previous_thread_refused", "s1.step.reason.previous_thread_unread",
  "s1.criteria.title", "s1.criteria.empty", "s1.criteria.passed", "s1.criteria.failed", "s1.criteria.unchecked",
  "s1.criteria.reason.failed", "s1.criteria.reason.unchecked", "s1.criteria.reason.unconnected",
  "s1.form.criterion.title", "s1.form.criterion.text", "s1.form.criterion.path", "s1.form.criterion.kind",
  "s1.form.criterion.exists", "s1.form.criterion.contains", "s1.form.criterion.sha256", "s1.form.criterion.value",
  "s1.form.criterion.submit",
  // Результат провалившейся и прерванной проверки (D1042).
  "s1.check.failed", "s1.check.interrupted", "s1.check.reason.workspace_unavailable", "s1.check.reason.file_missing",
  "s1.check.reason.read_failed", "s1.check.reason.path_outside", "s1.check.reason.file_too_large", "s1.check.reason.hash_mismatch",
  "s1.check.reason.not_text", "s1.check.reason.text_missing", "s1.check.reason.record_incomplete", "s1.check.reason.command_failed", "s1.check.reason.command_timeout", "s1.check.reason.command_not_run", "s1.check.reason.command_missing", "s1.check.reason.copy_missing", "s1.check.reason.copy_changed",
  // Находки QA и ревью (T1511-r1, D1044, D1046).
  "s1.step.relaunch", "s1.step.launchSent", "s1.step.launchHeld", "s1.step.held", "s1.step.openDiagnostics", "s1.step.ended", "s1.step.spawnLost", "s1.step.withdrawn", "s1.step.threadStarted", "s1.step.accepted", "s1.step.acceptedUnchecked", "s1.criteria.ownerLooks", "s1.accept.title", "s1.accept.titleUnread", "s1.accept.changed", "s1.accept.closed", "s1.accept.unread", "s1.step.attempt", "s1.step.lost", "s1.step.notSent", "s1.step.notSent.cancelled",
  "s1.step.notSent.changed", "s1.step.ownerUnread", "s1.check.passed", "s1.claim.text", "s1.claim.none", "s1.claim.previous", "s1.claim.previousMark", "s1.claim.empty",
  "s1.claim.corrupt", "s1.form.criterion.hint",
  "s1.stop.button", "s1.stop.requested", "s1.stop.stopped", "s1.stop.refused", "s1.stop.unknown", "s1.stop.lost", "s1.gate.decision", "s1.stop.replaced", "s1.stop.unproven", "s1.stop.advice", "s1.stop.adviceUnnamed",
  "s1.state.heldUnread", "s1.hold.unread", "s1.hold.unreadBlocks", "s1.hold.corrupt", "s1.hold.corruptUnknown", "s1.hold.stops", "s1.release.corruptBlocks", "s1.release.unexplained", "s1.launch.added", "s1.launch.removed", "s1.launch.noneNamed", "s1.release.projectUnnamed",
  "s1.stop.title",
  "s1.continue.line", "s1.continue.button", "s1.continue.changed",
  // D1212: прежний тред возврата ещё не остановлен.
  "s1.previous.stopping", "s1.previous.working", "s1.previous.refused", "s1.previous.open", "s1.previous.unnamed", "s1.previous.cancel",
];

describe("i18n area ui-s1 (owner P4-14)", () => {
  it("ключи равны литералу, порядок значим", () => {
    expect([...UI_S1_KEYS]).toEqual(KEYS_LITERAL);
  });
  it("повторов нет, все под s1.", () => {
    expect(new Set(UI_S1_KEYS).size).toBe(UI_S1_KEYS.length);
    expect(UI_S1_KEYS.filter((key) => !key.startsWith("s1."))).toEqual([]);
  });
});
