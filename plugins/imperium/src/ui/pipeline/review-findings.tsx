import type { ReviewFinding } from "../../core/domain/review-finding.ts";
import { words as w } from "../i18n/ru/pipeline.ts";
import { useRead } from "../state/use-read.ts";

export function CardReviewFindings({ read, runId, cardId, revision }: {
  read(runId: string, cardId: string): Promise<readonly ReviewFinding[]>;
  runId: string; cardId: string; revision: string;
}) {
  const { data, failed, load } = useRead(() => read(runId, cardId), revision, cardId);
  return <>
    {failed && <p role="alert">{w.findingsUnavailable} <button type="button" onClick={load}>{w.retry}</button></p>}
    {data && <ReviewFindings findings={data}/>}
  </>;
}

const states = { open: w.findingOpen, fixed: w.findingFixed, withdrawn: w.findingWithdrawn };

export function ReviewFindings({ findings }: { findings: readonly ReviewFinding[] }) {
  if (findings.length === 0) return null;
  const ordered = [...findings].sort((a, b) => a.no - b.no);
  const open = ordered.filter(finding => finding.state === "open");
  const closed = ordered.filter(finding => finding.state !== "open");
  return <section className="ip-findings" aria-label={w.findings}>
    <b>{w.findings}</b>
    {open.length > 0 && <FindingList findings={open}/>}
    {closed.length > 0 && <details><summary>{w.closedFindings(closed.length)}</summary><FindingList findings={closed}/></details>}
  </section>;
}

function FindingList({ findings }: { findings: readonly ReviewFinding[] }) {
  return <ul role="list">{findings.map(({ no, place, problem, need, state, note }) => <li key={no}>
    <header><em>№{no} · {states[state]}</em><code>{place}</code></header>
    <div>{problem}</div>
    <div><small>{w.findingNeed}</small>{need}</div>
    {note && <div><small>{w.findingNote}</small>{note}</div>}
  </li>)}</ul>;
}
