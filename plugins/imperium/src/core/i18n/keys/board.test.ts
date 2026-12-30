import { describe, expect, it } from "vitest";
import { BOARD_KEYS } from "./board.ts";

// Литерал переписан по карточкам P4-04, P4-05 и screens.md §3; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "board.confirm.title", "board.confirm.desc", "board.confirm.current",
  "board.confirm.none", "board.confirm.phrase", "board.confirm.touchid",
  "board.confirm.checking", "board.confirm.reportChanged", "board.confirm.unread",
  "board.quick.more", "board.confirm.noneHint", "board.confirm.phraseHint", "board.confirm.touchidHint",
  "board.confirm.limits", "board.confirm.edit", "board.confirm.save",
  "board.confirm.enable", "board.confirm.disable", "board.confirm.previous",
  "board.confirm.next", "board.confirm.minimum", "board.confirm.forgot",
  "board.confirm.reset", "board.confirm.show", "board.confirm.hide",
  "board.confirm.location", "board.confirm.wait", "board.confirm.saving",
  "board.confirm.failed", "board.confirm.changed", "board.confirm.declined",
  "board.confirm.offline", "board.confirm.rejected", "board.confirm.pause",
  "board.confirm.left", "board.confirm.locked", "board.confirm.accept",
  "board.confirm.ask", "board.confirm.remaining", "board.confirm.closeHint",
  "board.confirm.launch", "board.confirm.retry", "board.confirm.read",
  "board.confirm.saved", "board.confirm.macFailed",
  "board.first.bind", "board.first.create", "board.settings",
  "board.name", "board.search", "board.group.label", "board.group.none",
  "board.group.project", "board.group.campaign", "board.group.assignee", "board.filters",
  "board.filters.active", "board.filters.reset", "board.filter.campaign", "board.filter.agent",
  "board.filter.phase", "board.filter.server", "board.filter.host", "board.filter.blocked",
  "board.filter.decision", "board.filter.yes", "board.filter.no", "board.filter.chip",
  "board.filter.remove", "board.filter.refused", "board.column.cancelled", "board.column.unknown", "board.unassigned", "board.unknown",
  "board.attempt", "board.stopUnproven", "board.outcomeLate", "board.awaitingAction", "board.waiting.command", "board.waiting.file_change", "board.waiting.permission", "board.waiting.plan", "board.waiting.tool", "board.waiting.approval", "board.waiting.question", "board.waiting.form", "board.waiting.more", "board.waiting.open", "board.withdrawn", "board.withoutCheck", "board.modelMismatch", "board.place", "board.host.server", "board.server.local",
  "board.link.up", "board.link.degraded", "board.link.down", "board.link.unknown",
  "board.link.confirmed", "board.link.unconfirmed", "board.event.task.create", "board.event.task.update",
  "board.event.task.transition", "board.event.task.assign", "board.event.task.pause", "board.event.task.resume",
  "board.event.task.cancel", "board.event.task.archive", "board.event.none", "board.card.label",
  "board.card.noBlock", "board.empty.all", "board.empty.project", "board.empty.filtered", "board.empty.reset",
  "board.shown", "board.more",
  // P4-05, переписано по карточке и D872.
  "board.create", "board.create.done", "board.quick.text", "board.quick.project", "board.quick.pick", "board.quick.search", "board.quick.noMatch", "board.quick.recent", "board.quick.bound", "board.quick.other", "board.quick.projectNew", "board.quick.noProjects", "board.quick.executor", "board.quick.executorNew", "board.quick.launch", "board.quick.only", "board.quick.running", "board.quick.stopped", "board.quick.resume", "board.quick.leave", "board.quick.launched", "board.quick.launchIn", "board.quick.open", "board.quick.createdLaunched", "board.quick.close", "board.quick.existing", "board.quick.attachments", "board.quick.chatProjectMissing", "board.quick.creates", "board.quick.locked.yes", "board.quick.locked.maybe", "board.quick.step.read", "board.quick.step.bind", "board.quick.step.campaign", "board.quick.step.role", "board.quick.step.agent", "board.quick.step.publish", "board.quick.step.create", "board.quick.step.analyze", "board.quick.step.ready", "board.quick.step.assign", "board.quick.step.start", "board.quick.why.lost", "board.quick.why.notSent", "board.quick.why.stuck", "board.quick.why.noProject", "board.quick.why.noProjectMade", "board.quick.why.executorGone", "board.quick.why.executorGoneMade", "board.quick.why.closed", "board.quick.why.noModel", "board.quick.why.noPair", "board.quick.why.repo", "board.quick.why.repoMismatch", "board.quick.why.boundElsewhere", "board.quick.why.node", "board.quick.why.nodeNotReady", "board.quick.why.name", "board.quick.why.busy", "board.quick.why.briefTooLarge", "board.quick.why.other", "board.menu.open", "board.menu.move", "board.menu.assign",
  "board.menu.edit", "board.drag.work", "board.drag.review",
  // D896.
  "board.drag.barred", "board.drag.changeRequest",
  // Ревью T1471.
  "board.form.targetNone", "board.form.fresh", "board.form.takeFresh", "board.assign.fresh",
  "board.notice.task", "board.notice.close",
  "board.create.unconfirmed", "board.create.close", "board.notice.created", "board.create.reopen", "board.flight.sending",
  "board.flight.saving", "board.flight.pending", "board.flight.unconfirmed", "board.flight.done",
  "board.conflict", "board.refused.move", "board.refused.other", "board.refused.unknown",
  "board.refused.accept", "board.refused.details", "board.offline", "board.assign.title",
  "board.assign.pairs", "board.assign.empty", "board.assign.failed", "board.assign.option",
  "board.assign.submit", "board.hostLost", "board.notice.corruptTasks", "board.notice.corruptEvents", "board.notice.truncated", "board.assign.corrupt", "board.assign.truncated", "board.form.create", "board.form.edit", "board.form.title",
  "board.form.target", "board.form.targetOption", "board.form.workType", "board.form.workTypeNone",
  "board.form.workTypeUnknown",
  // T1552 (D1184).
  "board.menu.return", "board.menu.cancel", "board.menu.archive",
  "board.return.open", "board.return.title", "board.return.note", "board.return.submit",
  "board.cancel.running", "board.cancel.stopping", "board.cancel.notStopped", "board.cancel.refused", "board.cancel.unconfirmed", "board.cancel.notSent",
  "board.confirm.cancel", "board.confirm.archive",
  // T1557 (D1201): the four columns, the two selections and the line of a task.
  "board.section.waiting", "board.section.active", "board.section.new", "board.section.accepted", "board.section.cancelled", "board.section.archive", "board.state.inbox", "board.state.analysis", "board.state.ready", "board.state.idle", "board.state.queued", "board.state.launching", "board.state.running", "board.state.question", "board.state.stopping", "board.state.stopped", "board.state.finished", "board.state.silent", "board.state.threadFailed", "board.state.failedAgent", "board.state.failedInfra", "board.state.lost", "board.state.unknown", "board.state.superseded", "board.state.previousThread", "board.state.held", "board.state.decision", "board.state.context", "board.state.stateUnknown", "board.state.review", "board.state.reviewFailed", "board.state.reviewConfirm", "board.state.acceptance", "board.state.accepted", "board.state.acceptedUnchecked", "board.state.cancelled", "board.state.archive",
];

describe("i18n area board (owner P4-04)", () => {
  it("ключи равны литералу, порядок значим", () => {
    expect([...BOARD_KEYS]).toEqual(KEYS_LITERAL);
  });
  it("размер области — 280 (две строки надзора отдельных задач; колонки и строки состояния T1557; «задача уже создана» в окне чата D1209, четыре причины остановки по хвостам ревью, «свой узел ещё не готов» D1193, пять ключей задачи из чата T1554, приёмка без проверки, четырнадцать ключей ежедневных действий T1552; D1155: «Задача создана»; исход не пришёл D1136, снятый пуск и чужая модель, неподтверждённая остановка D1121, шесть ключей монтажа T1519), повторов нет, все под board.", () => {
    expect(BOARD_KEYS.length).toBe(280);
    expect(new Set(BOARD_KEYS).size).toBe(280);
    expect(BOARD_KEYS.filter((key) => !key.startsWith("board."))).toEqual([]);
  });
});
