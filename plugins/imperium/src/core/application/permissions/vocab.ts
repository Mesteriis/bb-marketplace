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
  ["question.ask", "contribute", "UAS"], ["question.answer", "contribute", "US"], ["result.report", "contribute", "A"],
  ["task.create", "operate", "UA"], ["task.update", "operate", "UA"], ["task.assign", "operate", "UAS"], ["task.handoff", "operate", "UAS"],
  ["task.pause", "operate", "UAS"], ["task.resume", "operate", "UAS"], ["thread.send", "operate", "UAP"],
  ["command.run", "operate", "A"], ["workspace.write", "operate", "A"], ["mcp.call", "operate", "A"],
  ["campaign.pause", "operate", "UA"], ["campaign.finish", "operate", "UA"],
  ["backup.run", "operate", "UAS"], ["export.run", "operate", "UAS"],
  ["profile.edit", "operate", "U"], ["profile.publish", "operate", "U"], ["skill.bind", "operate", "U"],
  ["mcp.bind", "operate", "U"], ["mcp.test", "operate", "U"],
  ["node.preflight", "operate", "USP"], ["node.drain", "operate", "US"], ["upstream.check", "operate", "US"],
  ["freeze_new", "operate", "UAS"], ["request_stop", "operate", "UAS"],
  ["change.decide", "govern", "UA"], ["requirement.modify", "govern", "UA"], ["criteria.modify", "govern", "U"],
  ["review.verify", "govern", "UA"], ["acceptance.record", "govern", "UA"],
  ["special.assassinorum.authorize", "govern", "UAS"], ["upstream.accept", "govern", "U"],
  ["release.publish", "admin", "U"], ["node.request_admission", "admin", "U"], ["node.admit", "admin", "U"], ["node.revoke", "admin", "U"],
  ["controller.transfer", "admin", "U"], ["credential.connect", "admin", "U"], ["grant.expand", "admin", "U"], ["budget.raise", "admin", "U"],
  ["secret.read", "admin", ""],
  // Ключ владельца (`permissions.md` §2, T301 S-08): смена и выдача кода — admin, только владелец основным ключом; восстановление
  // (запрос и применение) — класс recovery: A0 + код восстановления, подпись не требуется. Все — только транспорт `ui`.
  // `owner.unlock` в словаре нет: разблокировка по коду — функция `unlockOwner` (RPC панели), не операция `execute` (S2-02).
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

/** Набор A0 (`permissions.md` §5): чтение, предложения без эффекта и ограничивающие действия. */
const A0_EXTRA: readonly PermissionAction[] = ["comment.add", "context.request", "change.create", "task.pause", "campaign.pause", "freeze_new", "request_stop"];
export const A0_ACTIONS: ReadonlySet<PermissionAction> = new Set([...PERMISSION_ACTIONS.filter((a) => actionClass(a) === "observe"), ...A0_EXTRA]);
/** Закрытый набор A1 `claimed` (§5а): весь A0 и `result.report`. */
export const CLAIMED_ACTIONS: ReadonlySet<PermissionAction> = new Set([...A0_ACTIONS, "result.report"]);
/** Операции ключа владельца: выдаются только транспорту `ui` (приватный ключ и код не покидают панель). */
export const OWNER_UI_ONLY_ACTIONS: ReadonlySet<PermissionAction> = new Set([
  "owner.rotate", "owner.recovery_code.reissue", "owner.recover.cancel", "owner.recover.request", "owner.recover.apply",
]);
/** Действия приёмки: независимая роль (A1 `attested`) допустима только им (§5). */
export const ACCEPTANCE_ACTIONS: ReadonlySet<PermissionAction> = new Set(["review.verify", "acceptance.record"]);

const RANK: Readonly<Record<string, number>> = { A0: 0, A1claimed: 1, A1attested: 2, A2: 3 };

/** Код отказа по уровню уверенности или `undefined`, если уровня достаточно (§5, ADR-0006 §4а). */
export function assuranceDenial(kind: SubjectKind, assurance: Assurance, action: PermissionAction): "assurance_too_low" | "claimed_closed_set" | undefined {
  if (kind === "automation") return assurance === "internal" ? undefined : "assurance_too_low";
  if (kind === "peer_node") return assurance === "A3" ? undefined : "assurance_too_low";
  const rank = RANK[assurance];
  if (rank === undefined) return "assurance_too_low";
  // A2 (OwnerProof) бывает только у владельца (ADR-0011): агент с A2 — ошибка транспорта, права не получает.
  if (assurance === "A2" && kind !== "user") return "assurance_too_low";
  if (assurance === "A1claimed" && !CLAIMED_ACTIONS.has(action)) return "claimed_closed_set";
  const cls = actionClass(action);
  let min = 2;
  if (A0_ACTIONS.has(action)) min = 0;
  else if (action === "result.report") min = 1;
  else if (cls === "recovery") min = 0;
  else if (cls === "admin" || (cls === "govern" && !ACCEPTANCE_ACTIONS.has(action))) min = 3;
  return rank >= min ? undefined : "assurance_too_low";
}
