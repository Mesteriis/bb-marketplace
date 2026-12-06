// «Обзор»: one line per contract whose latest assessment is ready and not opened yet, with the way to it.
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
