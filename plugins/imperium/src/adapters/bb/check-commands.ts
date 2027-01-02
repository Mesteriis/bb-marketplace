import { steady } from "./check-command-steady.ts";
// К4 (T1575): вызов host-методов проверки командами. Любой сбой — «не запускалась» и «состояние неизвестно», а не итог.
import { readHostProgram } from "./host-program-source.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { CommandRun } from "../../core/ports/file-check.ts";
import { checkCommandsContract, CHECK_COMMAND_MS } from "./check-commands-host.ts";
import type { RestoreResult } from "./check-workspace-restore.ts";

/** Сверх срока команды: host снимает процессы и отдаёт конец вывода. */
const ANSWER_MS = 60_000;

export interface CommandHost {
  run(hostId: string, cwd: string, command: string, attemptId?: string): Promise<CommandRun>;
  retry(hostId: string, cwd: string, head: string, commands: readonly string[], attemptId: string, guard?: boolean): Promise<readonly CommandRun[] | null>;
  base(hostId: string, cwd: string): Promise<string | null>;
  baseline(hostId: string, cwd: string, head: string, base: string, command: string): Promise<CommandRun | null>;
  state(hostId: string, cwd: string): Promise<string | null>;
  /** Сохраняет содержимое и возвращает отслеживаемое к вершине. */
  restore(hostId: string, cwd: string, head: string): Promise<RestoreResult>;
  /** `null` — host не ответил. */
  head(hostId: string, cwd: string): Promise<{ readonly head: string | null; readonly changed: boolean } | null>;
}

export function commandHost(hosts: BbPluginApi["hosts"] | undefined, timeoutMs: number = CHECK_COMMAND_MS): CommandHost {
  const client = () => hosts!.experimental_client({ contract: checkCommandsContract });
  return {
    async run(hostId, cwd, command, attemptId) {
      try {
        const input = { cwd, command, timeoutMs, ...(attemptId === undefined ? {} : { attemptId }) };
        const done = await client().call("runCheckCommand", input, { hostId, timeoutMs: timeoutMs + ANSWER_MS });
        return { command, ...done };
      } catch {
        return { command, exitCode: null, timedOut: false, tail: "", durationMs: 0 };
      }
    },
    async retry(hostId, cwd, head, commands, attemptId, guard) {
      try {
        const { runs } = await client().call("retryCheckCommands", { cwd, head, commands: [...commands], timeoutMs, attemptId, ...(guard ? { guard } : {}) },
          { hostId, timeoutMs: 2 * commands.length * (timeoutMs + ANSWER_MS) + 2 * ANSWER_MS });
        return runs?.length === commands.length ? runs.map((run, i) => ({ command: commands[i]!, ...run })) : null;
      } catch {
        return null;
      }
    },
    async base(hostId, cwd) {
      try {
        return (await client().call("cardCheckBase", { cwd }, { hostId, timeoutMs: ANSWER_MS })).base;
      } catch {
        return null;
      }
    },
    async baseline(hostId, cwd, head, base, command) {
      try {
        const { run } = await client().call("runBaselineCommand", { cwd, head, base, command, timeoutMs },
          { hostId, timeoutMs: timeoutMs + 3 * ANSWER_MS });
        return run === null ? null : { command, ...run };
      } catch {
        return null;
      }
    },
    async state(hostId, cwd) {
      try {
        return (await client().call("workspaceState", { cwd }, { hostId, timeoutMs: ANSWER_MS })).state;
      } catch {
        return null;
      }
    },
    async restore(hostId, cwd, head) {
      try {
        return await client().call("restoreWorkspace", { cwd, head }, { hostId, timeoutMs: ANSWER_MS });
      } catch {
        return { restored: false };
      }
    },
    async head(hostId, cwd) {
      try {
        return await client().call("workspaceHead", { cwd }, { hostId, timeoutMs: ANSWER_MS });
      } catch {
        return null;
      }
    },
  };
}


export async function installAgentChecker({ hosts }: { readonly hosts?: BbPluginApi["hosts"] }, hostId: string): Promise<string | null> {
  if (hosts === undefined) return null;
  const checkerSource = await readHostProgram("imperium-check.mjs");
  const client = hosts.experimental_client({ contract: checkCommandsContract });
  return (await client.call("installChecker", checkerSource, { hostId, timeoutMs: 5_000 })).command;
}

/** Повтор использует ту же рабочую копию и то же ограничение времени. */
export function runSteady(host: Pick<CommandHost, "run">, hostId: string, cwd: string, command: string, attemptId: string | undefined): Promise<CommandRun> {
  return steady(() => host.run(hostId, cwd, command, attemptId));
}
