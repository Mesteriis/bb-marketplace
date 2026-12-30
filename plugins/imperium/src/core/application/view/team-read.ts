// P4-14: чтение состава и настройки пуска для шапки (`view.team`). Данные — `readTeamLimits` (P3B-15); право `node.view`
// проверяет обёртка P3C-06. Сколько занято сейчас, решает правило допуска: его подаёт источник, без него — `null`.
import { z } from "zod";
import { ATTESTABLE_PROVIDERS, type AttestableProvider } from "../../domain/executor-providers.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { readTeamLimits, type TeamLimits, type TeamRole } from "../team/team-limits.ts";
import { INVALID_INPUT, type ReadResult } from "./journal-read.ts";

export interface TeamSources {
  /** Занятые места роли (P3D-10, P7-14). */
  readonly live?: (role: TeamRole) => number | null;
}

export interface TeamRead extends TeamLimits {
  readonly providers: readonly { readonly providerId: AttestableProvider; readonly allowed: boolean }[];
}

/** Чужой режим из базы отдаётся как есть, но не длиннее: значения настроек пуска длиннее этого не пишутся. */
const MAX_MODE = 200;

const InputSchema = z.strictObject({});

/** Не число занятых мест — «неизвестно», а не ноль. */
const count = (value: unknown): number | null => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : null);

export function readTeam(reader: SqlReader, input: unknown, sources: TeamSources = {}): ReadResult<TeamRead> {
  if (!InputSchema.safeParse(input).success) return INVALID_INPUT;
  const { executors, reviewers, launch, invalid } = readTeamLimits(reader);
  const busy = (role: TeamRole) => count(sources.live?.(role));
  return {
    ok: true,
    value: {
      executors: { limit: executors.limit, live: busy("executors") },
      reviewers: { limit: reviewers.limit, live: busy("reviewers") },
      launch: { ...launch, permissionMode: [...launch.permissionMode].slice(0, MAX_MODE).join("") },
      providers: ATTESTABLE_PROVIDERS.map((providerId) => ({ providerId, allowed: launch.attestedProviders.includes(providerId) })),
      invalid,
    },
  };
}
