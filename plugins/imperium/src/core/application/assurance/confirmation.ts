// T1556 (D1204): подтверждение владельца. Режим хранит сам Империум (`meta`), по умолчанию не спрашивает. Спрашивают
// приёмку, изменение заявки и смену уже включённой защиты (`confirm-settings.ts`); прочее панель делает без вопросов.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Established } from "../subject.ts";
import type { OwnerConfirm } from "./levels.ts";

export const CONFIRM_MODE_KEY = "owner.confirm_mode";

/** Команды, для которых спрашивают включённое подтверждение. */
export const CONFIRMED_COMMANDS: ReadonlySet<string> = new Set(["task.accept", "pipeline.run.accept", "pipeline.run.choose", "change.decide"]);

/** Ключа нет — не спрашивают. Значение, которого эта версия не писала, защиту не выключает: спрашивают фразу. */
export function readConfirmMode(reader: SqlReader): OwnerConfirm {
  const value = reader.get<{ value: unknown }>("SELECT value FROM meta WHERE key = ?", [CONFIRM_MODE_KEY])?.value;
  if (value === undefined) return "none";
  return value === "none" || value === "touchid" ? value : "phrase";
}

export type Confirmation =
  /** Проверяется присланное доказательство; нет его — субъект не владелец. */
  | { readonly kind: "proof" }
  /** Владелец подтверждён без подписи. */
  | { readonly kind: "unsigned" }
  | { readonly kind: "required"; readonly method: "phrase" | "touchid" };

/** Что эта команда требует от субъекта. «Да» окна системы действует только на команду, которую им назвали. */
export function confirmationOf(reader: SqlReader, name: string, commandId: string, subject: Established): Confirmation {
  if (subject.unsigned !== true) return { kind: "proof" };
  const mode = CONFIRMED_COMMANDS.has(name) ? readConfirmMode(reader) : "none";
  if (mode === "none") return { kind: "unsigned" };
  if (mode === "touchid") return subject.confirmed === commandId ? { kind: "unsigned" } : { kind: "required", method: "touchid" };
  // Фраза — на каждую команду: ключ сессии, выданный раньше, её не заменяет.
  return subject.proof?.kind === "primary" ? { kind: "proof" } : { kind: "required", method: "phrase" };
}
