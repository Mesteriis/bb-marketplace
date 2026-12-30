// Ответ владельца переживает перезапуск вместе с подтверждением стадии.
import type { SqlReader } from "./sql-port.ts";

export const stageNoteKey = (runId: string, stageKey: string): string => `stage-note:${JSON.stringify([runId, stageKey])}`;

export function readStageNote(reader: SqlReader, runId: string, stageKey: string): string | null {
  return reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [stageNoteKey(runId, stageKey)])?.value ?? null;
}
