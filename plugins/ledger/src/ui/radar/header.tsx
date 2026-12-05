import type { RadarHeaderView } from "../../core/radar/contract.ts";
import { Button } from "../kit/button.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { statusText } from "./model.ts";
import { windowText } from "./opportunity-model.ts";
import "./radar.css";

const kindText = { watch: "законы", opportunity: "возможности" } as const;
const matchText = { met: "условия выполнены", unmet: "есть невыполненное условие", unknown: "не хватает данных" } as const;

/** The radar's current state in its main chat's header: Ledger's own data, no agent's words. Texts are shown as text. */
export function RadarHeaderRow({ header, openThread }: { header: RadarHeaderView; openThread(threadId: string): void }) {
  const queue = header.opportunities.filter(row => row.place === "queue").length;
  const working = header.opportunities.length - queue;
  return <section className="ledger-radar ledger-radar-header" aria-label="Сводка радара">
    <p className="ledger-radar-header-line">
      <strong>Радар:</strong> законы в очереди {header.laws.length} · возможности в очереди {queue}, в работе {working}
      {header.deadlines[0] ? ` · ближайший срок ${formatDay(header.deadlines[0].on)}` : ""}
    </p>
    <Disclosure label="Подробно">
      <div className="ledger-radar-block">
        <dl className="ledger-radar-lines">
          {header.runs.map(run => <div key={run.kind}><dt>Прогон: {kindText[run.kind]}</dt><dd className="ledger-radar-actions">
            {formatDay(run.startedAt.slice(0, 10))}, {statusText[run.status]}, новых {run.verified}
            {run.threads.map((id, index) => <Button key={id} onClick={() => openThread(id)}>{index === 0 ? "Исследователь" : "Проверяющий"}</Button>)}
          </dd></div>)}
        </dl>
        {header.laws.length > 0 && <ul className="ledger-radar-list" aria-label="Изменения законов в очереди">
          {header.laws.map(row => <li key={row.id}>{row.title} — {row.legal}, с {formatDay(row.from)}</li>)}</ul>}
        {header.opportunities.length > 0 && <ul className="ledger-radar-list" aria-label="Возможности">
          {header.opportunities.map(row => <li key={row.id}>{row.title} — {row.place === "queue" ? "ждёт решения" : "в работе"}, окно {
            windowText(row.window)}, {matchText[row.match]}</li>)}</ul>}
        {header.provisional.length > 0 && <ul className="ledger-radar-list" aria-label="Временные нормы">
          {header.provisional.map(row => <li key={row.id}>{row.title} — действует временно с {formatDay(row.since)}</li>)}</ul>}
        {header.deadlines.length > 0 && <ul className="ledger-radar-list" aria-label="Ближайшие сроки">
          {header.deadlines.map(row => <li key={`${row.what}-${row.id}`}>{formatDay(row.on)} — {row.what === "effect" ? "вступает в силу" : "конец подачи"}: {row.title}</li>)}</ul>}
        {header.missed.length > 0 && <ul className="ledger-radar-list" aria-label="Упущенные окна">
          {header.missed.map(row => <li key={row.id}>{row.title} — окно {windowText(row.window)} прошло; {row.next
            ? `следующее ${windowText(row.next)}` : "следующее неизвестно"}</li>)}</ul>}
      </div>
    </Disclosure>
  </section>;
}
