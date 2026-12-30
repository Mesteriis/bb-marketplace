import { CardIcon } from "./card-icon.tsx";
import { useRef, type ReactNode, type DragEventHandler } from "react";
import { lanes, words as w } from "../i18n/ru/pipeline.ts";
import { MovingColumns } from "./motion.ts";
import { usePlace } from "./place.ts";
import { boardStage, type StageCard } from "./card-stage.ts";

const icons = ["idea","queue","work","commands","review","test","merging","accepted","waiting_owner"] as const;
const lane = { new:1, work:2, commands:3, review:4, test:5, merging:6, accepted:7, waiting_owner:8, cancelled:-1 };

export function Columns<T extends StageCard>({ cards, doneTotal, backlog, questions, header, emptyWait = w.emptyWait, render, onDragOver, onDrop }: {
  header?: ReactNode;
  emptyWait?: string;
  cards: T[];
  doneTotal?: number;
  backlog?: { count: number; content: ReactNode };
  questions: ReactNode[];
  render: (card: T) => ReactNode;
  onDragOver?: DragEventHandler;
  onDrop?: DragEventHandler;
}) {
  const Container = backlog ? "div" : MovingColumns;
  const groups = lanes.map(() => [] as T[]);
  for (const card of cards) {
    if (card.state === "cancelled") continue;
    groups[lane[boardStage(card)]]?.push(card);
  }
  const counts = groups.map((items,i) => items.length + (i === 8 ? questions.length : i === 0 ? backlog?.count ?? 0 : 0));
  if(doneTotal!==undefined) counts[7]=doneTotal;
  const [selected, select] = usePlace("lane", backlog ? 0 : counts[8] ? 8 : Math.max(1, counts.findIndex(Boolean)));
  const last = useRef<HTMLElement>(null);
  function jump() {
    select(8);
    requestAnimationFrame(() => {
      last.current?.focus({preventScroll:true});
      last.current?.scrollIntoView?.({inline:"nearest",block:"nearest"});
    });
  }
  return <>
    <div className="ip-bar">
      {header}
      <div className="ip-switch">
      <select aria-label={w.status} value={selected} onChange={e => select(Number(e.target.value))}>
        {lanes.map((title,i) => (i || backlog) ? <option key={title} value={i}>{title} · {counts[i]}</option> : null)}
      </select>
      {!!counts[8] && <button onClick={jump}>{lanes[8]} · {counts[8]}</button>}
      </div>
    </div>
    <Container className="ip-columns">
      {lanes.map((title,i) => (i || backlog) ? (
        <section key={title} className="ip-lane" data-column={i} data-visible={i === selected}
          data-empty={!counts[i] && i > 0 && i < 8}
          ref={i === 8 ? last : undefined} tabIndex={i === 8 ? -1 : undefined}
          onDragOver={i === 1 ? onDragOver : undefined} onDrop={i === 1 ? onDrop : undefined}
          onPointerEnter={e => { if (e.pointerType !== "touch") e.currentTarget.dataset.pointing = ""; }}
          onPointerLeave={e => { delete e.currentTarget.dataset.pointing; }}>
          <h3 tabIndex={-1}>{title}<CardIcon state={icons[i]!}/><span>{counts[i]}</span></h3>
          <div className="ip-scroll">
            {i === 0 && backlog?.content}
            {i === 8 && questions}
            {i > 0 && !counts[i] && <p>{i === 8 ? emptyWait : w.emptyColumn}</p>}
            {groups[i]!.map(render)}
          </div>
        </section>
      ) : null)}
    </Container>
  </>;
}
