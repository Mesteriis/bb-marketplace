// «Диагностика» in the settings: which of Ledger's calls are slow. Names and times only.
import { useId } from "react";
import type { CallTiming } from "../../core/diagnostics/timings.ts";
import { DataTable } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Notice } from "../kit/notice.tsx";
import { diagnosticLimit, diagnosticRows } from "./diagnostics-model.ts";

type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export function Diagnostics({ timings }: { timings: Data<readonly CallTiming[]> }) {
  const heading = useId();
  return <section className="ledger-settings-section" aria-labelledby={heading}>
    <h2 id={heading}>Диагностика</h2>
    <p>Сколько времени занимают запросы Ledger и его фоновые задачи с запуска плагина. Только имена и время: что запрос
      получил и что ответил, сюда не попадает. Запрос дольше секунды записывается в журнал плагина.</p>
    <Disclosure label="Время запросов">
      {timings.status === "loading" ? <p role="status">Загрузка…</p>
        : timings.status === "error" ? <Notice tone="error">Время запросов не прочитано: {timings.message}</Notice>
        : timings.value.length === 0 ? <p>Запросов ещё не было.</p>
        : <>
          <DataTable label="Время запросов" columns={[
            { key: "name", label: "Запрос" }, { key: "count", label: "Раз", align: "end" }, { key: "average", label: "В среднем", align: "end" },
            { key: "max", label: "Самый долгий", align: "end" }, { key: "last", label: "Последний", align: "end" }, { key: "failed", label: "Ошибок", align: "end" },
          ]} groups={[{ id: "timings", rows: diagnosticRows(timings.value).map(row => ({ id: row.id, cells: { ...row } })) }]} />
          {timings.value.length > diagnosticLimit && <p>Показаны {diagnosticLimit} самых долгих из {timings.value.length}.</p>}
        </>}
    </Disclosure>
  </section>;
}
