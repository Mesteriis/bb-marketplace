// К8 (T1575, contract.md «Живое обновление»): толчок окну после записи, менявшей заявку, карточку или конвейер. Данных в
// нём нет — окно перечитывает `view.changes`; потерянный сигнал догоняется по номеру изменения. Зовётся после каждой
// зафиксированной единицы работы хранилища, поэтому отдельным командам и тактам помнить о нём не нужно.
import { latestChange } from "../../core/application/view/pipeline-changes-read.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";

export const PIPELINE_CHANNEL = "pipeline-changed";

export type Publish = (channel: string, payload: Record<string, never>) => unknown;

/** Возвращает проверку: прошла ли с прошлого раза запись конвейеров или заявок. */
export function pipelineSignal(reader: SqlReader, publish: Publish): () => void {
  const latest = (): number | undefined => {
    try {
      return latestChange(reader);
    } catch {
      // Таблиц конвейеров нет (прежняя схема) — окну нечего сообщать; оно догонит опросом.
      return undefined;
    }
  };
  let seen = latest();
  return () => {
    const seq = latest();
    if (seq === undefined || seq === seen) return;
    seen = seq;
    try {
      publish(PIPELINE_CHANNEL, {});
    } catch {
      // Запись уже зафиксирована: выгруженный или занятый хост не должен превращать её в отказ.
    }
  };
}
