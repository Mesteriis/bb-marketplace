// «Обзор»: one line per contract whose latest assessment is ready and not opened yet, with the way to it; beside them the
// deadlines of the quick actions' packages — the last day to send the notice, while it is ahead.
import { Notice } from "../kit/notice.tsx";
import { Button } from "../kit/button.tsx";
import "./contract-review.css";

export type ReadyReview = { contractId: string; clientId: string; clientName: string; reference: string; version: number };

export function ReviewsReady({ items, onOpen }: { items: readonly ReadyReview[]; onOpen(item: ReadyReview): void }) {
  if (!items.length) return null;
  return <Notice label="Готовые юридические оценки">
    <ul className="ledger-review-ready">{items.map(item => <li key={item.contractId}>
      <span>Готова юридическая оценка договора {item.reference} ({item.clientName}){item.version > 1 ? `, версия ${item.version}` : ""}.</span>
      <Button rank="quiet" onClick={() => onOpen(item)}>Открыть оценку</Button>
    </li>)}</ul>
  </Notice>;
}

export type PackageDeadline = { contractId: string; clientId: string; clientName: string; reference: string; runId: string; label: string; lastSendDay: string;
  daysLeft: number; state: string };
const left = (days: number) => days === 0 ? "сегодня" : `через ${days} дн.`;

export function PackageDeadlines({ items, onOpen }: { items: readonly PackageDeadline[]; onOpen(item: PackageDeadline): void }) {
  if (!items.length) return null;
  return <Notice label="Сроки комплектов по договорам" tone={items.some(item => item.daysLeft <= 7) ? "warning" : "info"}>
    <ul className="ledger-review-ready">{items.map(item => <li key={item.runId}>
      <span>{item.label} — договор {item.reference} ({item.clientName}): отправить уведомление не позже {item.lastSendDay.split("-").reverse().join(".")} — {left(item.daysLeft)}</span>
      <Button rank="quiet" onClick={() => onOpen(item)}>Открыть комплект</Button>
    </li>)}</ul>
  </Notice>;
}
