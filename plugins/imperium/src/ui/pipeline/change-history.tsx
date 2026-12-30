import { CHANGE_REANALYSIS_EXHAUSTED } from "../../core/domain/pipeline-change.ts";
import type { PipelineChange, PipelineChangeKind, PipelineChangeState } from "../../core/domain/pipeline-change.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { Thread, type Controls } from "./manage-menu.tsx";
import type { Snapshot } from "./port.ts";
import { ChangePreview } from "./change-preview.tsx";

const TITLE = "Изменения заявки";
const KIND: Record<PipelineChangeKind, string> = { discussion: "Сообщение", proposal: "Предложенное изменение", directive: "Указание" };
const STATE: Record<PipelineChangeState, string> = {
  received: "Получено", analyzing: "На разборе", awaiting_decision: "Ждёт решения", clarifying: "Нужно уточнение",
  applied: "Применено", rejected: "Отклонено",
};

function staleExplanation(reason?: string): string {
  const [code, ...keys] = reason?.split(" ") ?? [];
  if (code === "compensation_required") return `Работа (${keys.join(", ")}) уже вошла в ветку заявки. Нужно отдельное исправление.`;
  return "После изменения основы прежнее предложение нельзя применить. Нужен новый разбор.";
}

function Entry({ change, useThread, numbers, now, send, busy }: { change: PipelineChange; useThread?: UseExecutorThread | undefined;
  numbers: Map<string, number>; now: number; send: Controls["send"]; busy: boolean }) {
  const { impact: { source, text, failure, reanalysis }, kind, state } = change;
  const exhausted = failure?.code === CHANGE_REANALYSIS_EXHAUSTED;
  const creationStopped = state === "clarifying" && change.impact.creation?.after === null;
  const analysisStopped = state === "clarifying" && failure !== undefined;
  const runningAgain = reanalysis !== undefined && reanalysis.reason !== "owner_requested" && (state === "received" || state === "analyzing");
  const retry = exhausted || state === "clarifying";
  const label = runningAgain ? "Устарело, пересчитываем" : (exhausted || analysisStopped) ? "Нужно рассмотреть заново" : STATE[state];
  return <li><details open={retry || runningAgain || undefined}>
    <summary>{KIND[kind]} · {label}</summary>
    <p className="ip-question-text">{text}</p>
    {exhausted && <small role="status">{staleExplanation(reanalysis?.reason)}</small>}
    {failure && !exhausted && <small role="status">{creationStopped ? "Не удалось создать задачу разбора" : "Разбор прервался"} · {failure.code}</small>}
    {state === "awaiting_decision" && !failure && <ChangePreview change={change} numbers={numbers} now={now}/>}
    {retry && <button disabled={busy} onClick={() => void send({ name: "change.analyze", scope: { campaign: change.runId },
      expectedRev: change.rev, payload: { id: change.id } })}>{exhausted || analysisStopped ? "Рассмотреть заново" : "Рассмотреть"}</button>}
    {source.kind === "thread" && useThread && <Thread useThread={useThread} id={source.threadId} label="Открыть тред" />}
  </details></li>;
}

export function ChangeHistory({ data, useThread, send, busy }: Pick<Controls, "send" | "busy"> & { data: Snapshot; useThread?: UseExecutorThread | undefined }) {
  const { changes = [], changeIntakeIssue } = data;
  if (changes.length === 0 && !changeIntakeIssue) return null;
  const numbers = new Map(data.cards.map(card => [card.cardId, card.no]));
  return <section aria-label={TITLE}>
    <h3>{TITLE}</h3>
    {changeIntakeIssue && <p role="status">Не удалось дочитать сообщения главного треда.</p>}
    {changes.length > 0 && <ol>{changes.map((change) => <Entry key={change.id} change={change} useThread={useThread}
      numbers={numbers} now={data.now} send={send} busy={busy}/>)}</ol>}
  </section>;
}
