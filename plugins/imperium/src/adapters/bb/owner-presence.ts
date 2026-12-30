// T1556 (D1204): проверка присутствия владельца — своя маленькая программа macOS (LocalAuthentication: палец либо пароль Mac).
// Запускает её сервер плагина на этом Mac; система сама показывает на экране, что подтверждается. «Да» нигде не хранится:
// оно действует на ту команду, ради которой спросили. Программа — готовый файл пакета, перед запуском сверяется её сумма.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export type PresenceAnswer = "confirmed" | "declined" | "unavailable" | "failed";
export type PresenceAvailability =
  | { readonly available: true }
  /** `no_device` — ни пальца, ни пароля, либо у процесса нет сеанса с экраном. */
  | { readonly available: false; readonly reason: "not_mac" | "no_program" | "no_device" | "failed" };

export interface OwnerPresence {
  available(signal?: AbortSignal): Promise<PresenceAvailability>;
  /** `reason` — то, что система покажет владельцу. */
  confirm(reason: string, signal?: AbortSignal): Promise<PresenceAnswer>;
}

export interface PresenceProgram {
  readonly path: string;
  readonly sha256: string;
}

export interface PresenceOptions {
  readonly program: PresenceProgram | null;
  readonly platform: NodeJS.Platform;
  /** Сколько ждать ответа владельца. */
  readonly timeoutMs?: number;
}

const DIALOG_MS = 120_000;
/** Проверка доступности окна не показывает и человека не ждёт: экран настройки не должен висеть. */
const CHECK_MS = 5_000;
/** Коды выхода программы (`presence/imperium-presence.swift`). */
const ANSWERS: Readonly<Record<number, PresenceAnswer>> = { 0: "confirmed", 1: "declined", 2: "unavailable" };

function intact({ path, sha256 }: PresenceProgram): boolean {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex") === sha256;
  } catch {
    return false;
  }
}

/** Код выхода; `null` — не запустилась, прервана либо молчала дольше срока. Оболочки нет: причина уходит одним аргументом. */
function exitCode(path: string, args: readonly string[], timeout: number, signal: AbortSignal | undefined): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(path, [...args], { timeout, ...(signal === undefined ? {} : { signal }), killSignal: "SIGKILL", env: { PATH: "/usr/bin:/bin" } }, (error) => {
      if (error === null) return resolve(0);
      const { code, killed } = error as { code?: unknown; killed?: boolean };
      resolve(typeof code === "number" && killed !== true ? code : null);
    });
  });
}

export function createOwnerPresence({ program, platform, timeoutMs = DIALOG_MS }: PresenceOptions): OwnerPresence {
  /** Почему программу не запустить; `undefined` — можно. */
  const refusal = (): "not_mac" | "no_program" | undefined => {
    if (platform !== "darwin") return "not_mac";
    return program === null || !intact(program) ? "no_program" : undefined;
  };
  return {
    async available(signal) {
      const reason = refusal();
      if (reason !== undefined) return { available: false, reason };
      const code = await exitCode(program!.path, ["check"], CHECK_MS, signal);
      return code === 0 ? { available: true } : { available: false, reason: code === 2 ? "no_device" : "failed" };
    },
    async confirm(reason, signal) {
      if (refusal() !== undefined) return "unavailable";
      const code = await exitCode(program!.path, ["confirm", reason], timeoutMs, signal);
      return (code === null ? undefined : ANSWERS[code]) ?? "failed";
    },
  };
}

/** Сборка без программы: проверка присутствия недоступна. */
export const NO_PRESENCE: OwnerPresence = createOwnerPresence({ program: null, platform: "darwin" });
