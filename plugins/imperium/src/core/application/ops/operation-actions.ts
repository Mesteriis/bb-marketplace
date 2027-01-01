// Таблица «операция → действие права» (P3B-04, T257 D10): единственный источник действия для `registerOperation`.
// Переписана вручную по каталогу ADR-0006 §3 и закрытому словарю `permissions/vocab.ts`; добавляется только вместе с каталогом.
// Если у операции нет одноимённого действия, берётся ближайшее по смыслу и классу (решение D10, записано в отчёте T518).
import type { PermissionAction } from "../permissions/vocab.ts";

export const OPERATION_ACTIONS: Readonly<Record<string, PermissionAction>> = {
  "freeze_new": "freeze_new", "launch.unfreeze": "freeze_new", "request_stop": "request_stop",
  "task.create": "task.create", "task.update": "task.update", "task.transition": "task.update", "task.assign": "task.assign",
  "task.accept": "acceptance.record",
  "task.handoff": "task.handoff", "task.pause": "task.pause", "task.resume": "task.resume", "task.cancel": "task.cancel",
  "task.archive": "task.archive",
  "task.dependency_replace": "change.decide",
  // К6 (T1575): связь карточек заявки — только политике конвейера (обработчик).
  "task.dependency_add": "task.update",
  "task.estimate.set": "task.estimate.set", "task.estimate.get": "task.view",
  "view.filter": "task.view", "view.history": "history.view", "view.search": "task.view", "context.request": "context.request",
  "change.create": "change.create", "change.analyze": "change.create", "change.decide": "change.decide",
  "question.ask": "question.ask", "question.answer": "question.answer", "result.report": "result.report",
  "review.request": "review.request", "review.verify": "review.verify", "review.reject": "review.verify",
  "campaign.pause": "campaign.pause", "campaign.resume": "task.resume", "campaign.finish": "campaign.finish",
  "backup.run": "backup.run", "backup.verify": "backup.run", "export.run": "export.run",
  "profile.create": "profile.edit", "profile.clone": "profile.edit", "profile.edit": "profile.edit", "profile.validate": "profile.edit",
  "profile.publish": "profile.publish", "profile.archive": "profile.edit", "profile.export": "profile.edit",
  "profile.import": "profile.edit", "profile.trial": "profile.edit",
  "project.bind": "project.bind", "project.unbind": "project.bind", "project.introduce": "project.bind", "project.scheme.compose": "campaign.create",
  "skill.bind": "skill.bind", "mcp.bind": "mcp.bind", "mcp.grant": "grant.expand", "mcp.revoke": "mcp.bind", "mcp.test": "mcp.test",
  "node.preflight": "node.preflight", "node.request_admission": "node.request_admission", "node.admit": "node.admit",
  "node.drain": "node.drain", "node.revoke": "node.revoke", "node.quarantine_release": "node.admit",
  "controller.transfer_plan": "controller.transfer", "controller.transfer_commit": "controller.transfer",
  "special.assassinorum.propose": "special.assassinorum.authorize", "special.assassinorum.authorize": "special.assassinorum.authorize",
  "special.assassinorum.create": "special.assassinorum.authorize",
  "upstream.check": "upstream.check", "upstream.decide": "upstream.accept",
  // P3B-13: обработчики вносят карточки-владельцы.
  "reconcile.resolve": "reconcile.resolve", "revoke_authority": "revoke_authority", "campaign.create": "campaign.create",
  "attempt.start": "attempt.start", "effects.release": "effects.release", "check.run": "check.run", "criteria.modify": "criteria.modify",
  "node.admit_local": "node.admit", "role.create": "profile.edit", "role.resources.set": "profile.edit", "role.save": "profile.edit", "role.copy": "profile.edit",
  // P3B-15
  "team.limits.set": "budget.raise", "launch.settings.set": "grant.expand",
  // К8 (T1575): заявку создаёт, отдаёт в работу и продолжает только владелец.
  "pipeline.run.create": "campaign.create", "pipeline.run.start": "campaign.create", "pipeline.run.resume": "campaign.create",
  "pipeline.run.accept": "campaign.create", "pipeline.run.choose": "campaign.create",
  "pipeline.run.pause": "campaign.pause", "pipeline.run.stop": "request_stop",
  // К10 (T1575): конвейеры настраивает владелец, как роли и агентов.
  "pipeline.create": "profile.edit", "pipeline.save": "profile.edit", "pipeline.copy": "profile.edit", "pipeline.archive": "profile.edit",
  // К11: возврат и повтор пускают новые треды — тоже только владелец.
  "pipeline.run.return": "campaign.create", "pipeline.run.repeat": "campaign.create",
  // Идея в бэклоге (T1575): править — как создавать, убрать — как остановить.
  "pipeline.run.update": "campaign.create", "pipeline.run.delete": "request_stop", "pipeline.run.delete.selected": "request_stop",
};

/** Действие права операции каталога; операции вне каталога действия не получают (права по умолчанию нет). */
export function actionOf(name: string): PermissionAction {
  const action = Object.hasOwn(OPERATION_ACTIONS, name) ? OPERATION_ACTIONS[name] : undefined;
  if (action === undefined) throw new Error(`Операции «${name}» нет в каталоге ADR-0006 §3: действие права не определено.`);
  return action;
}
