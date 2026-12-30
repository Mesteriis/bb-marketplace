import type { ChannelEvidence, CommandScope } from "../../core/application/envelope.ts";
import type { PermissionAction } from "../../core/application/permissions/vocab.ts";
import { mayRead } from "../../core/application/view/journal-read.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { unsignedConfirmation } from "../../core/application/registry.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { panelEvidence } from "./panel.ts";

/** Разрешены ли все действия пользователю панели в этой области. */
export function permitted(context: TransportsContext, reader: SqlReader, name: string, actions: readonly PermissionAction[], scope: CommandScope): boolean {
  return readAllowed(context, panelEvidence(context), reader, name, actions, scope);
}

export function readAllowed(context: TransportsContext, evidence: ChannelEvidence, reader: SqlReader, name: string, actions: readonly PermissionAction[], scope: CommandScope): boolean {
  const established = context.boundary!.establish(reader, evidence, scope);
  if (!established.ok) return false;
  const now = context.clock.now();
  return actions.every((action) => context.permissions.forExecute({
    action, name, actor: established.subject.actor, scope, attemptId: undefined, now, reader,
  }).allowed);
}

/** Проверка действия от владельца панели без диалога фразы или отпечатка. */
export function ownerPanelAllowed(context: TransportsContext, reader: SqlReader, name: string, action: PermissionAction, scope: CommandScope): boolean {
  const established = context.boundary!.establish(reader, panelEvidence(context), scope);
  if (!established.ok || !established.subject.unsigned || established.subject.denied) return false;
  const { actor, basis } = established.subject;
  const now = context.clock.now();
  return context.permissions.forExecute({
    reader, actor, scope, now, action, name, attemptId: undefined,
    facts: { basis, assurance: actor.assurance, commandId: "", requestHash: "", ownerProof: unsignedConfirmation(now) },
  }).allowed;
}

/** Перечень разрешённых проектов для функции чтения: проверяется только названный. */
export function allowedProjects(context: TransportsContext, reader: SqlReader, name: string, actions: readonly PermissionAction[], projectId: string): ReadonlySet<string> {
  return new Set(projectId !== "" && permitted(context, reader, name, actions, { project: projectId }) ? [projectId] : []);
}

const EXPORT_RIGHTS = ["task.view", "campaign.view", "history.view", "journal.view"] as const;

export function transferAccess(context: TransportsContext, exporting = false) {
  const actions: readonly PermissionAction[] = exporting ? EXPORT_RIGHTS : ["task.view"];
  return (reader: SqlReader, projectId: string | null): boolean => projectId === null
    ? permitted(context, reader, "view.run", actions, {})
    : mayRead(allowedProjects(context, reader, "view.run", actions, projectId), projectId);
}

/** Тот же допуск владельца панели, что у обычных команд без фразы и отпечатка. */
export function transferOwner(context: TransportsContext, reader: SqlReader): string | undefined {
  const boundary = context.boundary!;
  const session = boundary.establish(reader, panelEvidence(context));
  if (!session.ok || session.subject.unsigned !== true) return undefined;
  const { actor } = session.subject;
  return actor.kind === "user" && actor.via === "ui" && actor.assurance === "A2" ? actor.id : undefined;
}
