// P3D-01f: профиль автора — от основания попытки команды, не из тела, области или слоёв прав. Те же связи, по которым историю
// авторства читает `authors.ts`: попытка → назначение той же задачи → ревизия профиля → профиль.
import type { OperationContext } from "../registry.ts";

/** `undefined` — профиля нет: поле автору не пишется, и история авторства задачи недостоверна (приёмка закрыта). */
export function profileOfAttempt(ctx: Pick<OperationContext, "tx" | "attemptId">): string | undefined {
  if (ctx.attemptId === undefined) return undefined;
  const row = ctx.tx.get<{ profile_id: string }>(
    "SELECT r.profile_id FROM execution_attempt a JOIN assignment s ON s.id = a.assignment_id AND s.task_id = a.task_id JOIN agent_profile_revision r ON r.id = s.profile_revision_id WHERE a.id = ?",
    [ctx.attemptId],
  );
  return row === undefined || row.profile_id.trim() === "" ? undefined : row.profile_id;
}
