// «Свежесть данных» (docs/specs/2026-12-12-ui-freshness-design.md): one line in the bar of «Обзор» — how fresh the
// sources are, what is behind the line on request, and «Обновить всё». State-free: the adapter reads and runs.
import { Button } from "../kit/button.tsx";
import { Notice } from "../kit/notice.tsx";
import type { Freshness, FreshnessFix } from "./model.ts";
import "./freshness.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export interface FreshnessLineProps {
  data: Resource<Freshness>;
  /** «Обновить всё» is running. */
  busy: boolean;
  /** What the last «Обновить всё» did; what it could not. */
  said: string;
  problem?: string;
  refresh(): void;
  /** Reads the money again: the line itself fails only with it. */
  retry(): void;
  /** Where a source is mended by hand: a statement on «Банковские счета», the connection on «ZenMoney». */
  open(target: Exclude<FreshnessFix, "refresh">): void;
}

const fixes: Record<Exclude<FreshnessFix, "refresh">, string> = { accounts: "Загрузить выписку", zenmoney: "Открыть ZenMoney" };

export function FreshnessLine({ data, busy, said, problem, refresh, retry, open }: FreshnessLineProps) {
  if (data.status === "loading") return <section className="ledger-freshness" aria-label="Свежесть данных">
    <p role="status" className="ledger-freshness-muted">Проверка свежести данных…</p>
  </section>;
  if (data.status === "error") return <section className="ledger-freshness" aria-label="Свежесть данных">
    <p role="alert" className="ledger-freshness-problem">Свежесть данных не прочитана: {data.message}</p>
    <Button rank="quiet" onClick={retry}>Повторить</Button>
  </section>;
  const view = data.value;
  return <section className="ledger-freshness" aria-label="Свежесть данных" data-state={view.state}>
    <details className="ledger-freshness-details">
      <summary><i className="ledger-freshness-dot" aria-hidden="true" /><span className="ledger-freshness-line">{view.line}</span></summary>
      <dl className="ledger-freshness-items">{view.items.map(item => <div key={item.id} data-state={item.state}>
        <dt>{item.label}</dt>
        <dd>{item.text}{item.fix && item.fix !== "refresh" && <>{" "}<button type="button" className="ledger-text-link" onClick={() => open(item.fix as Exclude<FreshnessFix, "refresh">)}>{fixes[item.fix]}</button></>}</dd>
      </div>)}</dl>
    </details>
    <Button rank="quiet" disabled={busy || !view.steps.length} onClick={refresh}>{busy ? "Обновляется…" : "Обновить всё"}</Button>
    <p role="status" className="ledger-freshness-said">{said}</p>
    {problem && <Notice tone="error">{problem}</Notice>}
  </section>;
}
