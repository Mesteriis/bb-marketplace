// Закрытый словарь прав (C-PRM-1 версия 1, `agent-profiles/permissions.md` §1, §2, §5, §5а). Таблица переписана вручную;
// действие добавляется только вместе с классом, перечнем субъектов и тестом отказа (правило изменения словаря).
import type { Assurance } from "../envelope.ts";

export const ACTION_CLASSES = ["observe", "contribute", "operate", "govern", "admin", "recovery"] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];

/** U — пользователь-владелец, A — агент, S — автоматизация, P — peer-узел (`permissions.md` §2). */
export type SubjectKind = "user" | "agent" | "automation" | "peer_node";
const SUBJECT_LETTER: Record<string, SubjectKind> = { U: "user", A: "agent", S: "automation", P: "peer_node" };

/** [действие, класс, субъекты]. Субъект «—» (пустая строка) — действие не выдаётся никому. */
const ROWS = [
  ["task.view", "observe", "UAS"], ["campaign.view", "observe", "UAS"], ["history.view", "observe", "UAS"], ["journal.view", "observe", "UAS"],
  ["node.view", "observe", "UAS"],
  ["comment.add", "contribute", "UA"], ["context.request", "contribute", "UA"], ["change.create", "contribute", "UA"],
  ["question.ask", "contribute", "UAS"], ["question.answer", "contribute", "UAS"], ["result.report", "contribute", "A"],
  ["task.create", "operate", "UA"], ["task.update", "operate", "UA"],
  // P3B-13 (D422): отмена, архивация и сдача на проверку не открываются правом правки.
  ["task.cancel", "operate", "UA"], ["task.archive", "operate", "UA"], ["review.request", "operate", "UA"],
  ["task.assign", "operate", "UAS"], ["task.handoff", "operate", "UAS"],
  // Оценка задачи (D160, D343): агенту — только A1 `attested`; собственное текущее назначение проверяет операция.
  ["task.estimate.set", "operate", "UA"],
  ["task.pause", "operate", "UAS"], ["task.resume", "operate", "UAS"], ["thread.send", "operate", "UAP"],
  ["command.run", "operate", "A"], ["workspace.write", "operate", "A"], ["mcp.call", "operate", "A"],
  ["campaign.pause", "operate", "UA"], ["campaign.finish", "operate", "UA"],
  ["backup.run", "operate", "UAS"], ["export.run", "operate", "UAS"],
  ["profile.edit", "operate", "U"], ["profile.publish", "operate", "U"], ["skill.bind", "operate", "U"],
  ["mcp.bind", "operate", "U"], ["mcp.test", "operate", "U"],
  // P3B-09 (D358): привязка проекта и её снятие; по прецеденту `mcp.bind`.
  ["project.bind", "operate", "U"],
  ["node.preflight", "operate", "USP"], ["node.drain", "operate", "US"], ["upstream.check", "operate", "US"],
  ["freeze_new", "operate", "UAS"], ["request_stop", "operate", "UAS"],
  // P3B-13 (D591, D687): ручная выдача попытки и запуск проверки — только владелец.
  ["attempt.start", "operate", "U"], ["check.run", "operate", "US"],
  ["change.decide", "govern", "UA"], ["requirement.modify", "govern", "UA"], ["criteria.modify", "govern", "U"],
  ["review.verify", "govern", "UA"], ["acceptance.record", "govern", "UA"],
  ["special.assassinorum.authorize", "govern", "UAS"], ["upstream.accept", "govern", "U"],
  // P3B-13 (D471, D592, D597): ответ на вопрос сверки, новая кампания, снятие удержания эффектов.
  ["reconcile.resolve", "govern", "U"], ["campaign.create", "govern", "U"], ["effects.release", "govern", "U"],
  ["release.publish", "admin", "U"], ["node.request_admission", "admin", "U"], ["node.admit", "admin", "U"], ["node.revoke", "admin", "U"],
  ["controller.transfer", "admin", "U"], ["credential.connect", "admin", "U"], ["grant.expand", "admin", "U"], ["budget.raise", "admin", "U"],
  // P3B-13 (D534): отзыв полномочий.
  ["revoke_authority", "admin", "U"],
  ["secret.read", "admin", ""],
  // Ключ владельца (`permissions.md` §2, T301 S-08). Словарь закрытый и держит все имена, хотя из них продукт спрашивает только
  // `owner.rotate` — подпись прежней фразой при смене защиты (`confirm-settings.ts`). Все — только транспорт `ui`.
  ["owner.rotate", "admin", "U"], ["owner.recovery_code.reissue", "admin", "U"], ["owner.recover.cancel", "admin", "U"],
  ["owner.recover.request", "recovery", "U"], ["owner.recover.apply", "recovery", "U"],
  // Запрещённые всем: в словаре, чтобы вызов давал `unknown_action_for_subject`, а не «неизвестное действие» (ADR-0006 §4, R12).
  ["criteria.weaken", "govern", ""], ["pause.override", "operate", ""], ["retry.unbounded", "operate", ""],
] as const;

export type PermissionAction = (typeof ROWS)[number][0];

export const PERMISSION_ACTIONS: readonly PermissionAction[] = ROWS.map((r) => r[0]);

const CLASS = new Map<string, ActionClass>(ROWS.map((r) => [r[0], r[1]]));
const SUBJECTS = new Map<string, readonly SubjectKind[]>(ROWS.map((r) => [r[0], [...r[2]].map((c) => SUBJECT_LETTER[c] as SubjectKind)]));

export const isPermissionAction = (name: unknown): name is PermissionAction => typeof name === "string" && CLASS.has(name);
export const actionClass = (action: PermissionAction): ActionClass => CLASS.get(action) as ActionClass;
export const actionSubjects = (action: PermissionAction): readonly SubjectKind[] => SUBJECTS.get(action) as readonly SubjectKind[];

/**
 * Открыто одной политике автоматизации сверх букв строки (К6, T1575, контракт «Стыки сервера» 12): шагу конвейера. Прочей
 * автоматизации эти действия по-прежнему не выдаются словарём.
 */
const PIPELINE_OPENED: ReadonlySet<string> = new Set<PermissionAction>(["task.create", "task.update", "attempt.start", "review.request", "review.verify", "acceptance.record"]);

export const actionOpenTo = (action: PermissionAction, { kind, id }: { readonly kind: SubjectKind; readonly id: string }): boolean =>
  actionSubjects(action).includes(kind) || (kind === "automation" && id === "pipeline" && PIPELINE_OPENED.has(action));

/** Набор A0 (`permissions.md` §5): чтение, предложения без эффекта и ограничивающие действия. */
const A0_EXTRA: readonly PermissionAction[] = ["comment.add", "context.request", "change.create", "task.pause", "campaign.pause", "freeze_new", "request_stop"];
export const A0_ACTIONS: ReadonlySet<PermissionAction> = new Set([...PERMISSION_ACTIONS.filter((a) => actionClass(a) === "observe"), ...A0_EXTRA]);
/** Закрытый набор A1 `claimed` (§5а): весь A0 и `result.report`. */
export const CLAIMED_ACTIONS: ReadonlySet<PermissionAction> = new Set([...A0_ACTIONS, "result.report"]);
/** Операции ключа владельца, ответ сверки и отзыв полномочий: только транспорт `ui` (приватный ключ и код не покидают панель). */
export const OWNER_UI_ONLY_ACTIONS: ReadonlySet<PermissionAction> = new Set([
  "owner.rotate", "owner.recovery_code.reissue", "owner.recover.cancel", "owner.recover.request", "owner.recover.apply",
  "reconcile.resolve", "revoke_authority",
]);
/**
 * Транспортное правило — данные словаря (D55, ADR-0011 §2.4): запрос и применение восстановления принимает только `ui`. Агент `via=tool`
 * с верным кодом, `cli` и `federation` получают `transport_not_allowed` до проверки флагов и кода; в `no_active_credential` — так же.
 */
export const OWNER_UI_ONLY_TRANSPORT_ACTIONS: ReadonlySet<PermissionAction> = new Set(["owner.recover.request", "owner.recover.apply"]);
/** Действия приёмки: независимая роль (A1 `attested`) допустима только им (§5). */
export const ACCEPTANCE_ACTIONS: ReadonlySet<PermissionAction> = new Set(["review.verify", "acceptance.record"]);

const RANK: Readonly<Record<string, number>> = { A0: 0, A1claimed: 1, A1attested: 2, A2: 3 };

function minimumRank(action: PermissionAction): number {
  const cls = actionClass(action);
  let min = 2;
  if (A0_ACTIONS.has(action)) min = 0;
  else if (action === "result.report") min = 1;
  else if (cls === "recovery") min = 0;
  else if (cls === "admin" || (cls === "govern" && !ACCEPTANCE_ACTIONS.has(action))) min = 3;
  return min;
}

/** Код отказа по уровню уверенности или `undefined`, если уровня достаточно (§5, ADR-0006 §4а). */
export function assuranceDenial(kind: SubjectKind, assurance: Assurance, action: PermissionAction): "assurance_too_low" | "claimed_closed_set" | undefined {
  if (kind === "automation") return assurance === "internal" ? undefined : "assurance_too_low";
  if (kind === "peer_node") return assurance === "A3" ? undefined : "assurance_too_low";
  return actorDenial(kind, assurance, action);
}

function actorDenial(kind: SubjectKind, assurance: Assurance, action: PermissionAction): ReturnType<typeof assuranceDenial> {
  const rank = RANK[assurance];
  if (rank === undefined) return "assurance_too_low";
  // A2 (OwnerProof) бывает только у владельца (ADR-0011): агент с A2 — ошибка транспорта, права не получает.
  if (assurance === "A2" && kind !== "user") return "assurance_too_low";
  if (assurance === "A1claimed" && !CLAIMED_ACTIONS.has(action)) return "claimed_closed_set";
  const min = minimumRank(action);
  return rank >= min ? undefined : "assurance_too_low";
}
