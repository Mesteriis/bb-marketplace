import { usePlace } from "./place.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Card, Run } from "./port.ts";
import { timeline } from "./timeline.ts";
import { now as runStates, chart as t, states, steps, words as w } from "../i18n/ru/pipeline.ts";
import { ganttStyle } from "./gantt-style.ts";

import { timeScale } from "./time-scale.ts";
const percent = (n: number) => n + "%";

export function Gantt({ cards, run, open, now: serverTime, receivedAt }: {
  cards: Card[]; run: Run; open: (id: string) => void; now: number; receivedAt?: number;
}) {
  const [focused, focusRow] = useState<string>();
  const [id, select] = usePlace("selected", undefined);
  const [related, filter] = usePlace("related", false);
  const [past, show] = usePlace("past", false);
  const [tick, setTime] = useState(() => performance.now());
  const container = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(1100);
  useLayoutEffect(() => {
    if (!container.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (run.endedAt != null) return;
    const timer = setInterval(() => {
      if (!document.hidden) setTime(performance.now());
    }, 15000);
    return () => clearInterval(timer);
  }, [run.endedAt]);
  const elapsed = receivedAt == null ? 0 : Math.max(0, tick - receivedAt);
  const latest = cards.reduce((last, card) => {
    let fact = Math.max(last, card.createdAt ?? 0, card.startedAt ?? 0, card.endedAt ?? 0, card.waiting?.since ?? 0);
    for (const step of card.steps) fact = Math.max(fact, step.startedAt ?? 0, step.endedAt ?? 0);
    return fact;
  }, Math.max(run.startedAt ?? 0, run.waiting?.since ?? 0));
  const now = Math.max(latest, run.endedAt ?? (Number.isFinite(serverTime) ? serverTime + elapsed : 0));
  const finished = run.endedAt != null || run.state === "done" || run.state === "stopped";
  const status = (c: Card) => run.state === "stopped" && c.endedAt == null
    ? (c.startedAt == null ? t.unstarted : runStates.stopped) : c.waitingForMain ? w.waitingForMain(c.waitingForMain) : c.waitingForSlot ? w.waitingForSlot : states[c.state];
  const graph = timeline(cards, now, finished);
  const selected =
    cards.find((c) => c.cardId === id) ??
    cards.find((c) => c.state !== "accepted" && graph.get(c.cardId)!.next.length) ??
    cards[0];
  const initial = useRef(false);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el || initial.current || !el.clientWidth || !selected) return;
    initial.current = true;
    if (el.clientWidth < 700) el.scrollLeft = Math.max(0, 400 - (el.clientWidth - 160) * 0.55);
    el.style.setProperty("--ig-offset", el.scrollLeft + "px");
  }, [selected, width]);
  if (!selected) return <p>{t.empty}</p>;
  const focus = graph.get(selected.cardId)!;
  const ids = new Set([selected.cardId, ...focus.previous, ...focus.next]);
  const visible = cards.filter((c) => focused === c.cardId || ids.has(c.cardId) || (!related && (past || c.state !== "accepted")));
  const positions = new Map(visible.map((c, i) => [c.cardId, i]));
  const numbers = (ids: string[]) =>
    cards
      .filter((c) => ids.includes(c.cardId))
      .map((c) => "№" + c.no)
      .join(", ");
  const origin = Math.min(run.startedAt ?? now, ...cards.map((c) => c.createdAt ?? now));
  const levels = Math.max(0, ...Array.from(graph.values(), (r) => r.level));
  const label = width < 640 ? 160 : Math.min(410, Math.round(width * 0.26));
  const scale = Math.max(400, width - label - 92 * levels - 30);
  const total = scale + Math.max(levels * 92 + 30, levels ? 240 : 30);
  const {clock, stamps, x, space} = timeScale(origin, now, scale);
  const until = (end: number | null) => end != null ? clock(end) : finished ? clock(now) : t.now;
  const bars = visible.map((c) => {
    const row = graph.get(c.cardId)!;
    const left = row.start != null ? Math.min(scale - 4, x(row.start)) : row.level ? scale + 20 + (row.level - 1) * 92 : scale - 136;
    const right = row.end != null ? Math.max(left + 4, x(row.end)) : left + (row.level ? 68 : 136);
    return { c, row, left, right };
  });
  const height = width > 1800 ? 44 : 37;
  return (
    <>
      <style>{ganttStyle}</style>
      <div className="ip-bar">
        <div aria-live="polite">
          <b>№{selected.no}</b>{selected.waitingForSlot && selected.holder?.roleTitle && " · " + selected.holder.roleTitle} · {status(selected)}
          {focus.previous.length > 0 && "　" + w.after + " " + numbers(focus.previous)}
          {focus.next.length > 0 && "　" + (selected.state === "accepted" ? t.unlocks : t.blocked) + " " + numbers(focus.next)}
        </div>
        <button onClick={() => open(selected.cardId)}>
          {t.open} №{selected.no}
        </button>
        <button aria-pressed={related} onClick={() => filter(!related)}>
          {related ? t.all : t.related}
        </button>
        <button disabled={related} onClick={() => show(!past)}>
          {past ? t.hide : t.show}
        </button>
      </div>
      <div className="ig" ref={container} onScroll={({currentTarget}) =>
        currentTarget.style.setProperty("--ig-offset", currentTarget.scrollLeft + "px")}>
        <div style={{ width: label + total }}>
          <div className="ig-axis">
            <b style={{ width: label }}>
              {t.title} · {cards.length}
            </b>
            {stamps.map((time) => (
              <span key={time} style={{ left: label + x(time) + 5 }}>
                {clock(time)}
              </span>
            ))}
            <strong style={{ left: label + scale - space + 6 }}>{clock(now)}</strong>
            {levels > 0 && <span style={{ left: label + scale + 12 }}>{t.future}</span>}
          </div>
          <div className="ig-rows">
            {bars.map(({ c, row, left, right }) => {
              const future = row.level > 0;
              const title = future ? t.queued : row.start == null ? (finished ? t.unstarted : t.noTime) :
                c.startedAt == null ? clock(row.start) : clock(row.start) + " – " + until(c.endedAt);
              const stepTitle = (s: Card["steps"][number]) =>
                steps[s.kind] + " · " + w.round + " " + s.round + " · " + clock(s.startedAt!) + " – " + until(s.endedAt);
              const description = [
                "№" + c.no + " " + c.title, c.waitingForSlot && c.holder?.roleTitle, status(c), status(c) !== title && title,
                row.previous.length && w.after + " " + numbers(row.previous),
                row.next.length && (c.state === "accepted" ? t.unlocks : t.blocked) + " " + numbers(row.next),
                row.waitEnd != null && t.waiting + " " + clock(c.createdAt) + " – " + clock(row.waitEnd),
                ...c.steps.filter(s => s.startedAt != null).map(stepTitle),
              ].filter(Boolean).join(" · ");
              return (
                <button
                  key={c.cardId}
                  className="ig-row"
                  style={{ height }}
                  aria-pressed={selected === c}
                  onClick={() => select(c.cardId)}
                  onDoubleClick={() => open(c.cardId)}
                  aria-label={description}
                  onFocus={() => focusRow(c.cardId)}
                  onBlur={() => focusRow(undefined)}
                >
                  <span className="ig-label" style={{ width: label }} title={c.waitingForMain ? w.waitingForMain(c.waitingForMain) : c.title}>
                    <small>№{c.no}</small>
                    {c.title}
                    {(c.waitingForSlot || c.waitingForMain) && <span className="ig-slot">{status(c)}</span>}
                  </span>
                  <span className="ig-track" style={{ width: total }}>
                    {row.waitEnd != null && (
                      <i
                        className="ig-delay"
                        title={t.waiting}
                        style={{ left: x(c.createdAt), width: Math.max(0, Math.min(left - 4, x(row.waitEnd)) - x(c.createdAt)) }}
                      />
                    )}
                    <span
                      className="ig-bar"
                      data-future={future}
                      data-state={c.state}
                      data-empty={!future && row.start == null}
                      style={{ left, width: right - left }}
                      title={title}
                    >
                      {c.steps.map((s, j) =>
                        s.startedAt == null ? null : (
                          <i
                            key={j}
                            data-state={s.kind}
                            title={stepTitle(s)}
                            style={{
                              left: percent(((x(s.startedAt) - left) * 100) / (right - left)),
                              width: percent((Math.max(0, x(s.endedAt ?? now) - x(s.startedAt)) * 100) / (right - left)),
                            }}
                          />
                        ),
                      )}
                      <b>{future ? "№" + c.no : row.start == null ? title : c.state === "accepted" ? "✓" : status(c)}</b>
                    </span>
                  </span>
                </button>
              );
            })}
            <svg aria-hidden="true" style={{ left: label, width: total, height: height * bars.length }}>
              {stamps.map((time) => (
                <path key={time} d={"M" + x(time) + " 0V" + height * bars.length} stroke="var(--border)" />
              ))}
              <path d={"M" + scale + " 0V" + height * bars.length} stroke="var(--blue)" />
              {bars.map(({ row, c, left }, i) =>
                row.previous.map((from) => {
                  const pos = positions.get(from);
                  if (pos === undefined) return null;
                  const active = c === selected || from === selected.cardId;
                  if ((!active && row.start != null) || (row.start == null && !row.level)) return null;
                  const begin = bars[pos].right,
                    top = (pos + 0.5) * height,
                    y = (i + 0.5) * height;
                  const elbow = begin + Math.max(7, (left - begin) * 0.45);
                  const route = left - begin < 15 ? "h7 V" + (y - height / 2) + " H" + (left - 9) : "H" + elbow;
                  return (
                    <path
                      key={from}
                      d={"M" + begin + " " + top + route + " V" + y + " H" + (left - 2) + " m-5 -4 l5 4 -5 4"}
                      fill="none"
                      stroke={active ? "var(--blue)" : "var(--muted-foreground)"}
                      strokeWidth={active ? 2 : 1}
                      opacity={active ? 1 : 0.45}
                    />
                  );
                }),
              )}
            </svg>
          </div>
        </div>
      </div>
      <div className="ip-bar">
        <small>{t.guide}</small>
        <em data-state="accepted">{states.accepted}</em>
        <em>{states.work}</em>
        <em data-state="review">
          {states.review} · {states.test}
        </em>
        <em data-state="rework">{states.rework}</em>
        <small>┄ {t.waiting}</small>
      </div>
    </>
  );
}
