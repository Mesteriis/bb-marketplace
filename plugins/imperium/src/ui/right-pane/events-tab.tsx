// Вкладка «События» (P4-06): порядок — локальный `seq`; время источника на порядок не влияет.
import type { ReactNode } from "react";
import { formatDate } from "../i18n/format.ts";
import { timeZoneOf, useUiValue, type UiStore } from "../state/view-state.ts";
import type { EventPage, EventRow, RightPanePort } from "./ports.ts";
import { labelOf, readingBody, rightT, stateText, TabFrame, useReading, useReadKey, type RightTranslator } from "./tab-frame.tsx";

export interface Look {
  readonly t: RightTranslator;
  readonly timeZone: string;
}

const when = ({ t, timeZone }: Look, at: number | null): string => (at === null || !Number.isFinite(at) ? t("right.events.noData") : formatDate(at, timeZone));

/** A stage change by its word; any other — by its word or «Событие», with the machine name under it (D853). */
function actionOf(t: RightTranslator, action: string): ReactNode {
  const label = action === "none" ? null : labelOf(`board.event.${action}`);
  if (label !== null) return <b data-part="action">{label}</b>;
  return (
    <>
      <b data-part="action">{labelOf(`right.action.${action}`) ?? t("right.events.unknown")}</b>
      <span data-part="machine-name" data-meta>
        <small>{action}</small>
      </span>
    </>
  );
}

function row(look: Look, event: EventRow): ReactNode {
  const { t } = look;
  const actor = event.actor.kind === "unknown" ? t("right.actor.unknown") : `${labelOf(`right.actor.${event.actor.kind}`) ?? event.actor.kind} ${event.actor.id}`;
  return (
    <li key={event.seq} data-seq={event.seq}>
      {event.clustered ? (
        <span data-part="meta">
          {`${t("right.events.node", { node: event.originNodeId })} · ${t("right.events.source", { time: when(look, event.sourceTs) })} · ${t("right.events.received", { time: when(look, event.receivedTs) })}`}
        </span>
      ) : (
        <span data-part="meta">{when(look, event.sourceTs)}</span>
      )}
      {actionOf(t, event.action)}
      <span>{actor}</span>
      {event.reason === null ? null : <span>{t("right.events.reason", { reason: event.reason })}</span>}
      <span data-part="meta">{labelOf(`status.eventConfidence.${event.confidence}`) ?? event.confidence}</span>
      {event.ownerLevel === undefined ? null : <span data-part="owner-level">{labelOf(`assurance.level.${event.ownerLevel}`)}</span>}
    </li>
  );
}

/** The journal as a list, newest first: the tab of the project and the history of one task. */
export function eventList(look: Look, page: EventPage, empty: ReactNode): ReactNode {
  const { t } = look;
  return (
    <>
      {page.corrupt === 0 ? null : <p data-part="corrupt">{t("right.corrupt", { count: page.corrupt })}</p>}
      {page.rows.length === 0 ? empty : <ol data-part="events">{[...page.rows].sort((a, b) => b.seq - a.seq).map((event) => row(look, event))}</ol>}
      {page.more ? <p data-part="more">{t("right.events.more")}</p> : null}
    </>
  );
}

export function EventsTab({ store, port, t = rightT }: { readonly store: UiStore; readonly port?: RightPanePort | undefined; readonly t?: RightTranslator }) {
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const { key, projectId } = useReadKey(store);
  const reading = useReading(key, port, port === undefined ? undefined : () => port.events(projectId), projectId ?? "");
  const list = (page: EventPage): ReactNode => eventList({ t, timeZone }, page, stateText(t("right.events.empty")));
  return <TabFrame name="events">{port === undefined ? stateText(t("right.unconnected")) : readingBody(t, reading, list)}</TabFrame>;
}
