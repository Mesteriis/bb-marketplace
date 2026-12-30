import { ChangePreviewData } from "../../core/domain/pipeline-change-proposal.ts";
import type { PipelineChange } from "../../core/domain/pipeline-change.ts";
import { changePreview as label } from "../i18n/ru/pipeline.ts";
import { duration, reason } from "./forecast-text.ts";

const groups = ["keep", "rework", "add", "remove"] as const;
const display = (p: { status: string; remainingMs?: number | undefined }) =>
  p.status === "actual" ? "Готово" : p.remainingMs === undefined ? label.unknown : duration(p.remainingMs);
const detail = (items: readonly string[]) => items.join(" · ");

export function ChangePreview({ change, numbers, now }: {
  change: PipelineChange; numbers: Map<string, number>; now: number;
}) {
  const view = ChangePreviewData.safeParse(change.impact.proposal).data;
  if (!view) return null;
  const { forecast } = view;
  return <section aria-label={label.title}>
    {view.kind === "requirements" && <p>{label.noPlan}</p>}
    {view.preparations?.length ? <p>{label.preparations} · {detail(view.preparations.map(({ no, stageKey }) =>
      no === null ? stageKey : "№" + no))}</p> : null}
    {view.changes.map(({ before, after, reason: why }) => <div key={after?.id ?? before?.id}>
      {before && <p>{label.before} · {before.id} · {before.title} · {detail([before.check ?? "", before.expected ?? ""].filter(Boolean))}</p>}
      {after && <p>{label.after} · {after.id} · {after.title} · {detail([after.check ?? "", after.expected ?? ""].filter(Boolean))}</p>}
      {!after && <p>{label.withdrawn} · {why}</p>}
    </div>)}
    {view.positions && groups.map(group => {
      const rows = view.positions?.filter(row => row.group === group) ?? [];
      return <details key={group}><summary>{label.groups[group]} · {rows.length}</summary>
        <ul>{rows.map(row => {
          const number = row.fact && numbers.get(row.fact.taskId);
          return <li key={row.key}>
            <b>{number ? "№" + number : row.key}</b> · {row.reason}
            {row.effect === "correct" && <p>{label.correct}</p>}
            {row.effect === "compensate" && <p>{label.compensate}</p>}
            {row.effect === "retest" && <p>{label.retest} · {detail(row.checks ?? [])}</p>}
            {row.nextKey && <p>{label.next} · {row.nextKey}</p>}
            {row.previous && <p>{label.before} · {detail([...(row.previous.covers ?? []), ...row.previous.commands])}</p>}
            {row.replacement && <p>{label.after} · {detail([...(row.replacement.covers ?? []), ...row.replacement.commands])}</p>}
          </li>;
        })}</ul>
      </details>;
    })}
    {view.interfaces?.map(item => <details key={item.key}><summary>{item.path}</summary>
      {item.before && <p>{label.before} · {item.before}</p>}
      {item.after && <p>{label.after} · {item.after}</p>}
      {item.consumers.length > 0 && <p>{label.consumers} · {detail(item.consumers)}</p>}
    </details>)}
    {view.scenarios.length > 0 && <details><summary>{label.scenarios}</summary><ul>{view.scenarios.map((scenario, i) => <li key={i}>{scenario}</li>)}</ul></details>}
    {forecast.status === "unknown" ? <p>{label.unknown}</p> : <>
      <p>{label.before} · {display(forecast.before.p50)} / {display(forecast.before.p90)}</p>
      <p>{label.ifApplied} · {display(forecast.after.p50)} / {display(forecast.after.p90)}</p>
      {forecast.delta.p50 !== null && forecast.delta.p90 !== null && <small>{label.delta} · {
        [forecast.delta.p50, forecast.delta.p90].map(value => (value < 0 ? "−" : value > 0 ? "+" : "") + duration(Math.abs(value))).join(" / ")
      }</small>}
      {forecast.after.p50.remainingMs === undefined && [...forecast.after.gaps, ...forecast.after.blockers].map(({ code }, i) =>
        <p key={i}>{reason({ code }, numbers, now)}</p>)}
      {forecast.after.conditional && <p>{label.conditional} · {display(forecast.after.conditional.p50)} / {display(forecast.after.conditional.p90)}</p>}
    </>}
  </section>;
}
