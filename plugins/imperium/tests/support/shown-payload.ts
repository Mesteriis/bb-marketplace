// T1566: тело приёмки называет отпечаток того, что сейчас в базе, — как окно, только что прочитавшее задачу.
import { shownMark } from "../../src/core/application/shown-mark.ts";
import type { SqlReader } from "../../src/core/storage/sql-port.ts";

export const shownPayload = (reader: SqlReader, taskId = "t1") => ({ shown_mark: shownMark(reader, taskId) });
