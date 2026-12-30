import { describe, expect, it } from "vitest";
import { UI_RIGHT_KEYS } from "./ui-right.ts";

// Литерал переписан вручную по карточке P4-06 и screens.md §4; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "right.tabs", "right.tab.task", "right.tab.attention", "right.tab.events", "right.unconnected", "right.failed",
  "right.task.none", "right.noData", "right.empty",
  "right.section.checks", "right.section.attempt", "right.section.history", "right.section.requirements", "right.section.context", "right.section.artifacts",
  "right.attempt.current", "right.attempt.previous", "right.attempt.none", "right.attempt.roleVersion", "right.attempt.profileRevision", "right.attempt.number", "right.attempt.state", "right.attempt.assignee",
  "right.attempt.place", "right.attempt.thread", "right.attempt.stopUnproven", "right.attempt.withdrawn", "right.attempt.awaitingAction", "right.attempt.replaced", "right.attempt.unassigned", "right.attempt.serverPlaced",
  "right.roleObservation.title",
  "right.roleObservation.brief",
  "right.roleObservation.catalog",
  "right.roleObservation.report",
  "right.roleObservation.prepared",
  "right.roleObservation.sent",
  "right.roleObservation.requested",
  "right.roleObservation.observed",
  "right.roleObservation.unknown",
  "right.roleObservation.source",
  "right.roleObservation.late",
  "right.roleObservation.serverName",
  "right.roleObservation.scope.bb-builtin",
  "right.roleObservation.scope.bb-project",
  "right.roleObservation.scope.bb-user",
  "right.roleObservation.scope.provider-project",
  "right.roleObservation.scope.provider-user",
  "right.roleObservation.scope.shared-project",
  "right.roleObservation.scope.shared-user",
  "right.roleObservation.scope.plugin",
  "right.roleObservation.preferred",
  "right.roleObservation.none",
  "right.roleObservation.unconfirmed",
  "right.roleObservation.confirmed",
  "right.roleObservation.read",
  "right.roleObservation.seen",
  "right.roleObservation.used",
  "right.roleObservation.unavailable",
  "right.roleObservation.skipped",
  "right.roleObservation.tools",
  "right.roleObservation.servers",
  "right.roleObservation.idle",
  "right.roleObservation.ready",
  "right.roleObservation.error",
  "right.roleObservation.disabled",
  "right.roleObservation.needs-approval",
  "right.roleObservation.needs-auth",
  "right.roleObservation.absent",
  "right.overview.title", "right.overview.blockers", "right.overview.noBlockers", "right.overview.confirmed", "right.overview.counted", "right.overview.noRequirements",
  "right.queue.empty", "right.queue.dangerous", "right.queue.question", "right.queue.reconcile", "right.queue.pipeline", "right.queue.pipelineAnswer", "right.queue.source", "right.queue.blocks", "right.queue.blocksNone",
  "right.queue.noTimeout", "right.queue.options", "right.queue.recommended", "right.queue.candidates", "right.queue.advisory", "right.queue.answer",
  "right.queue.sending", "right.queue.pickOption", "right.queue.pickCandidate", "right.queue.saved", "right.queue.closed", "right.queue.failed", "right.queue.badReply",
  "right.decision.bind", "right.decision.forged", "right.decision.cancelSpawn", "right.decision.retry", "right.decision.delivered", "right.decision.cancelSend",
  "right.consequence.bind", "right.consequence.forged", "right.consequence.cancelSpawn", "right.consequence.retry", "right.consequence.delivered", "right.consequence.cancelSend",
  "right.confirm.title", "right.confirm.confirm",
  "right.events.empty", "right.events.unknown", "right.events.reason", "right.events.node", "right.events.source", "right.events.received", "right.events.noData",
  "right.actor.user", "right.actor.agent", "right.actor.system", "right.actor.owner",
  // P4-06b: разделы «Вопросы» и «Отчёт», очередь без решений и отказы настоящих чтений.
  "right.section.questions", "right.section.reports", "right.check.command", "right.report.executor", "right.report.noText", "right.report.corrupt",
  "right.requirement.withdrawn", "right.applicability.current", "right.applicability.needs_review", "right.applicability.reaffirmed", "right.applicability.superseded",
  "right.corrupt", "right.truncated", "right.events.more", "right.events.pickProject",
  // T1553: тред исполнителя и действия журнала словами.
  "right.thread.open", "right.thread.waits", "right.action.campaign.create", "right.action.context.request", "right.action.criteria.modify", "right.action.check.run", "right.action.attempt.start", "right.action.effects.release", "right.action.review.verify", "right.action.review.reject", "right.action.task.accept",
  "right.action.pipeline.run.create",
  "right.action.pipeline.run.start",
  "right.action.pipeline.run.pause",
  "right.action.pipeline.run.resume",
  "right.action.pipeline.run.stop",
  "right.action.pipeline.run.return",
  "right.action.pipeline.run.repeat",
  "right.action.pipeline.run.accept",
  "right.action.pipeline.run.choose",
  "right.action.pipeline.run.update",
  "right.action.pipeline.run.delete",
  "right.action.result.report", "right.action.request_stop", "right.action.freeze_new", "right.action.launch.unfreeze", "right.action.executor.assigned", "right.action.dispatch.registered", "right.action.dispatch.spawning", "right.action.dispatch.bound", "right.action.dispatch.model_verified", "right.action.dispatch.model_mismatch", "right.action.dispatch.model_unverified", "right.action.dispatch.unknown", "right.action.dispatch.late_response", "right.action.attempt.thread_gone", "right.action.attempt.host_mismatch", "right.action.reconcile.opened", "right.action.project.bind", "right.action.role.save", "right.action.role.copy", "right.action.role.create", "right.action.profile.create", "right.action.profile.edit", "right.action.profile.publish", "right.action.node.admit_local", "right.action.launch.settings.set", "right.action.team.limits.set", "right.action.owner.configured", "right.action.owner.session.opened",
  "right.queue.readOnly", "right.queue.spawnText", "right.queue.sendText",
  "right.source.reconcile", "right.source.pipeline", "right.actor.unknown",
  "right.read.not_found", "right.read.invalid_input", "right.read.projection_invalid", "right.read.storage_unavailable", "right.read.no_reply", "right.read.bad_reply", "right.read.other", "right.questions.truncated",
];

describe("i18n area ui-right (owner P4-06)", () => {
  it("ключи равны литералу, порядок значим", () => {
    expect([...UI_RIGHT_KEYS]).toEqual(KEYS_LITERAL);
  });
  it("повторов нет, все под right.", () => {
    expect(new Set(UI_RIGHT_KEYS).size).toBe(UI_RIGHT_KEYS.length);
    expect(UI_RIGHT_KEYS.filter((key) => !key.startsWith("right."))).toEqual([]);
  });
});
