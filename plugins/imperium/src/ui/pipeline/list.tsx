import { ForecastBatch } from "./forecast-feed.tsx";
import { RunForecast } from "./forecast.tsx";
import { HeaderActions } from "./header-slot.tsx";
import { DeleteSeveralRequests } from "./delete-request.tsx";
import { StartField } from "./start-field.tsx";
import { useState, type ReactNode } from "react";
import { finishStartedWords, words as w, now } from "../i18n/ru/pipeline.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import type { Draft, PipelinePort, RunRow, PipelineRow, RequestDeletionQuery } from "./port.ts";

export function Progress({ run }: { run: RunRow }) {
  return run.total ? (
    <span className="ip-progress">
      {run.accepted} {w.of} {run.total}
      <progress value={run.accepted} max={run.total} />
    </span>
  ) : (
    <span>{w.planned}</span>
  );
}
export function List({
  rows,
  pipes,
  open,
  port, send, useThread,
  busy,
  catalogFailed,
  create,
  newProject,
  groupName, deletionScope, reload,
}: {
  rows: RunRow[];
  pipes: PipelineRow[];
  open: (id: string, card?: string, question?: boolean) => void;
  port: Pick<PipelinePort,"run" | "deletion">; send: (draft:Draft)=>Promise<unknown>; useThread?: UseExecutorThread;
  busy: boolean;
  catalogFailed: boolean;
  create: () => void;
  newProject?: ReactNode;
  groupName?: string;
  deletionScope?: RequestDeletionQuery;
  reload?: () => void;
}) {
  const [query, search] = useState("");
  const [filter, choose] = useState("");

  const visible = rows.filter(
    (r) => (!filter || r.pipelineId === filter) && r.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function row(r: RunRow) {
    const queued = r.state === "backlog";
    return (
      <div
        key={r.runId}
        className="ip-line"
      >
        <button className="ip-row" onClick={() => open(r.runId, undefined, r.productChoice)}>
          <span>
            <b>{r.title}</b><RunForecast run={r}/>
            <small>{r.projectName}{r.source==="chat" && " · "+w.fromChat}{r.source==="cli" && " · "+w.fromCli}{r.source==="review" && " · "+w.fromReview}</small>
          </span>
          <span>{r.pipelineName}</span>
          <span>{queued ? "" : r.stageTitle}</span>
          {queued ? <span /> : <Progress run={r} />}
          <span>
            <em data-state={r.state}>
              {r.productChoice ? "Нужен ваш выбор" : now[r.now.kind]} {r.now.cardNo ? "№" + r.now.cardNo : ""}
              {r.finishStarted && ` · ${finishStartedWords.status}`}{r.finishStartedDone && ` · ${finishStartedWords.done}`}
              {r.finishStartedBlocked !== undefined && ` · ${finishStartedWords.blocked(r.finishStartedBlocked)}`}
            </em>
            {!!r.waitingCards && <small data-state="waiting_owner">{w.waitingCards} · {r.waitingCards}</small>}
          </span>
        </button>
        {queued && (
          <StartField item={r} port={port} busy={busy} send={send} useThread={useThread}/>
        )}
      </div>
    );
  }
  return (
    <ForecastBatch ids={visible.filter(r=>r.state!=="backlog").map(r=>r.runId)}>
      <div className="ip-bar">
        <h2>{groupName ?? w.all}</h2>
        <input
          type="search"
          aria-label={w.search}
          placeholder={w.search}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label={w.pipeline} value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="">{w.any}</option>
          {pipes.map((p) => (
            <option key={p.pipelineId} value={p.pipelineId}>
              {p.name}
            </option>
          ))}
        </select>
        {newProject}
        {port.deletion && <DeleteSeveralRequests port={port.deletion} query={deletionScope ?? {}}
          busy={busy} done={reload ?? (() => undefined)} />}
        <HeaderActions><button className="ip-primary" disabled={catalogFailed} onClick={create}>
          ＋ {w.create}
        </button></HeaderActions>
      </div>
      {visible.some((r) => r.state === "backlog") && (
        <section>
          <h3>{w.backlog}</h3>
          {visible.filter((r) => r.state === "backlog").map(row)}
        </section>
      )}
      <section className="ip-table">
        <div className="ip-row">
          <span>{w.project}</span>
          <span>{w.pipeline}</span>
          <span>{w.stage}</span>
          <span>{w.accepted}</span>
          <span>{w.status}</span>
        </div>
        {visible.filter((r) => r.state !== "backlog").map(row)}
        {!visible.length && <p>{w.empty}</p>}
      </section>
    </ForecastBatch>
  );
}
