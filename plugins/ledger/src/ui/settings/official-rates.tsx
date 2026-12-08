// «Официальные курсы» (rates history slice): the one place where the state of both official sources is seen — by source
// and currency — with «Обновить», which runs both steps now. The ECB's block in the invoice card and the Bank of Russia's
// block of small slice 10 stay where they are; the steps behind them are the same.
import { useId, useState } from "react";
import type { CbrHistoryRatesView } from "../../core/russia-tax/contract.ts";
import type { EcbRatesView } from "../../core/spain-tax/contract.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Notice } from "../kit/notice.tsx";
import { officialRatesRows } from "./official-rates-model.ts";

type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export function OfficialRates({ ecb, cbr, refresh }: { ecb: Data<EcbRatesView>; cbr: Data<CbrHistoryRatesView>; refresh(): Promise<void> }) {
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const rows = officialRatesRows(ecb, cbr).map(row => ({ id: row.id, cells: { ...row } }));
  return <section className="ledger-settings-section" aria-labelledby={heading}>
    <h2 id={heading}>Официальные курсы</h2>
    <p>Ledger сам загружает историю официальных курсов за 5 лет и дополняет её раз в сутки: справочный курс ЕЦБ, который
      Banco de España публикует как cambio oficial, — по валютам ваших данных, после 17:00 по Франкфурту; официальный курс евро
      ЦБ РФ. В запросах уходят только код валюты и даты.</p>
    <DataTable label="Официальные курсы" columns={[
      { key: "source", label: "Источник" }, { key: "currency", label: "Валюта" }, { key: "span", label: "Загружено" },
      { key: "days", label: "Дней с курсом", align: "end" }, { key: "run", label: "Последний запуск" }, { key: "problem", label: "Осталось и ошибка" },
    ]} groups={[{ id: "rates", rows }]} />
    {busy && <p role="status">Идёт обновление курсов: запросы по годам; после отказа сервиса — до трёх попыток с паузой.</p>}
    {failure && <Notice tone="error">Курсы не обновлены: {failure}</Notice>}
    <div><Button rank="secondary" disabled={busy} onClick={() => {
      setBusy(true);
      setFailure(null);
      refresh().catch((error: unknown) => setFailure(error instanceof Error ? error.message : "запрос не выполнен."))
        .finally(() => setBusy(false));
    }}>{busy ? "Обновление…" : "Обновить"}</Button></div>
  </section>;
}
