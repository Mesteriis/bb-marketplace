// Ревью T1590: владелец вправе удалить тред после сдачи, и хост тогда не называет, где его рабочая копия. Окружение живого
// треда запоминается, чтобы фиксацию, проверку и слияние было по чему вести дальше.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";

const key = (threadId: string): string => `pipeline:env:${threadId}`;

export const rememberedEnvironment = (reader: SqlReader, threadId: string): string | undefined => metaGet(reader, key(threadId));

export function rememberEnvironment(tx: Tx, threadId: string, environmentId: string, now: number): void {
  if (rememberedEnvironment(tx, threadId) !== environmentId) metaSet(tx, key(threadId), environmentId, now, "pipeline");
}
