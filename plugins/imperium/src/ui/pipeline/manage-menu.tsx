import { ProjectChoice } from "./project-choice.tsx";
import { SchemeProposal } from "./scheme-proposal.tsx";
import { StartField } from "./start-field.tsx";
import { CurrentPlace } from "./place.ts";
import { useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { Decision } from "../kit/decision.tsx";
import { finishStartedWords, actions, words as w, errors, editor, resultCommitMissing } from "../i18n/ru/pipeline.ts";
import type { Snapshot, Draft, Action } from "./port.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";

export function command({ run }: Snapshot, verb: string, payload: object = {}): Draft {
  return { name: "pipeline.run." + verb, scope: { campaign: run.runId }, expectedRev: run.rev, payload };
}

export function Thread({ useThread, id, label = w.thread, onOpen }: {
  useThread: UseExecutorThread; id: string; label?: string; onOpen?: (open: () => void) => void;
}) {
  const thread = useThread(id);
  return <button onClick={() => onOpen ? onOpen(thread.open) : thread.open()}>{label}</button>;
}

export type Controls = {
  data: Snapshot;
  busy: boolean;
  send: (d: Draft) => Promise<unknown>;
  error?: string;
  useThread?: UseExecutorThread;
  retryChoiceRead?: (requested: boolean) => void;
};
type Props = { card?: Snapshot["cards"][number]; allowed?: Action[]; threadId?: string } & Controls;
export function Manage(props: Props) {
  return <RevisionMenu {...props} />;
}

function SurveyAnswer({ data, busy, send }: Controls) {
  const [note, edit] = useState("");
  const [rev, remember] = useState(data.run.rev);
  const value = note.trim();
  const stale = rev !== data.run.rev;
  return <div className="if-prompt">
    <label>{w.surveyAnswer}<textarea rows={4} maxLength={4000} value={note} disabled={busy}
      onChange={(event) => { remember(data.run.rev); edit(event.target.value); }} /></label>
    {stale && <span role="alert">{editor.changed}</span>}
    <button disabled={busy || stale || !value} onClick={() => void send(command(data, "resume", { note: value }))}>
      Отправить ответ
    </button>
  </div>;
}

function canAnswerSurvey(run: Snapshot["run"], allowed: Props["allowed"], card: Props["card"]) {
  const wait = run.waiting;
  return allowed?.includes("resume") && !card && run.state === "waiting_owner" && wait?.reason === "stage_ready"
    && typeof wait.params?.questionsPath === "string";
}

function verificationMessage({ waiting, resultHead }: Snapshot["run"]): string {
  switch (waiting?.params?.resultVerificationIssue) {
    case "project_unbound": return errors.result_project_unbound;
    case "host_unavailable": return errors.result_host_unavailable;
    case "commit_missing": return resultHead ? resultCommitMissing(resultHead.slice(0, 8)) : errors.result_unverified;
    default: return errors.result_unverified;
  }
}

function RevisionMenu({ data, busy, send, error, useThread, allowed, threadId, card, retryChoiceRead }: Props) {
  const { run, stages } = data;
  const snapshot = data.requirements?.status==="available" && data.requirements.mode==="snapshot" ? data.requirements : null;
  const missing = data.requirements !== undefined && data.requirements.status !== "legacy" && !snapshot;
  const changeOpen = data.changes?.some(row => row.kind === "proposal" && row.impact.failure?.code !== "requirements_unavailable"
    && (row.state === "clarifying" ? row.impact.failure === undefined : ["received", "analyzing", "awaiting_decision"].includes(row.state)));
  const changed = snapshot !== null && (!snapshot.resultHead || snapshot.resultHead !== run.resultHead);
  const unverified = run.waiting?.params?.resultVerification === "pending";
  const place = useContext(CurrentPlace);
  const key = allowed ? "question" : "stage";
  const saved = !card && place ? place[key] : undefined;
  const [rev, remember] = useState(saved?.rev ?? run.rev);
  const stale = rev !== run.rev;
  const [stopping, stop] = useState(false);
  const [dialog, show] = useState<"return" | "repeat" | undefined>(saved?.dialog);
  const [stage, pick] = useState(saved?.stage ?? run.stageKey);
  const [note, edit] = useState(saved?.note ?? "");
  useLayoutEffect(() => {
    if (!place || card) return;
    if (dialog) place[key] = { dialog, rev, stage, note };
    else delete place[key];
  }, [place, card, key, dialog, rev, stage, note]);
  const choices = stages.filter((s) => s.state !== "ahead" && s.state !== "skipped" && s.kind !== "owner");
  const target = choices.at(-1);
  const liveRetry = run.waiting?.reason === "returns_exceeded" && run.waiting.params.cause === "live";
  const liveRetryStage = liveRetry ? choices.find(({ key }) => key === run.waiting?.params.retryStage) : undefined;
  const submit = async () => {
    if (
      !stale &&
      dialog &&
      (await send(command(data, dialog, { stage_key: stage, ...(note.trim() ? { note: note.trim() } : {}) })))
    )
      show(undefined);
  };
  function action(a: Action) {
    if (a === "show_as_is" || a === "allow_protected" || a === "return_protected") return null;
    if (a === "choose") return <ProjectChoice key={a} {...{ data, busy, send, error, retryChoiceRead }} />;
    if (a === "open_thread") return useThread && threadId ? <Thread key={a} useThread={useThread} id={threadId} /> : null;
    if (a === "repeat" && liveRetry) return liveRetryStage
      ? <button key={a} disabled={busy} onClick={() => void send(command(data, a, { stage_key: liveRetryStage.key }))}>{w.retry}</button> : null;
    if ((a === "return" || a === "repeat") && !target) return null;
    const accept = a === "accept_merge" || a === "accept_keep";
    return (
      <button
        key={a}
        disabled={busy || (accept && (changed || missing || changeOpen || unverified))}
        className={a === "accept_merge" ? "ip-primary" : ""}
        onClick={() => {
          remember(run.rev);
          if (a === "stop") {
            stop(true);
            return;
          }
          if (a === "return" || a === "repeat") {
            if (!target) return;
            pick(target.key);
            edit("");
            show(a);
          } else if (accept) {
            const merge = a === "accept_merge";
            void send(command(data, "accept", {
              merge,
              ...((merge || snapshot) && run.resultHead ? { shown_head: run.resultHead } : {}),
            }));
          } else void send(command(data, a));
        }}
      >
        {actions[a]}
      </button>
    );
  }
  const survey = canAnswerSurvey(run, allowed, card);
  return (<>
    {run.schemeProposal && allowed?.includes("accept_merge") && <SchemeProposal proposal={run.schemeProposal} />}
    {changed && allowed?.includes("accept_merge") && <small role="alert">{errors.result_shown_changed}</small>}
    {unverified && <small role="status">{verificationMessage(run)}</small>}
    {survey && <SurveyAnswer key={run.runId + ":" + run.waiting?.since} data={data} busy={busy} send={send} />}
    <div className="ip-actions">
      {allowed ? (
        allowed.filter((a) => !survey || a !== "resume").map(action)
      ) : run.state === "backlog" ? (
        <StartField item={run} busy={busy} send={send} useThread={useThread}/>
      ) : run.state === "running" || run.state === "paused" || run.finishStarted ? (
        <>
          {run.state !== "paused" && <button disabled={busy} onClick={() => send(command(data, "pause"))}>{w.pause}</button>}
          {run.state === "running" && !run.finishStarted && <button disabled={busy}
            onClick={() => send(command(data, "pause", { finish_started: true }))}>{finishStartedWords.action}</button>}
          {(run.finishStarted || run.state === "paused") && action("resume")}
          <details>
            <summary>{w.manage}</summary>
            <div>
              {action("repeat")}
              {action("return")}
              {action("stop")}
            </div>
          </details>
        </>
      ) : null}
      {stopping && (
        <Decision
          title={errors.stopQuestion}
          onClose={() => {
            if (!busy) stop(false);
          }}
        >
          <p>{run.title}</p>
          {stale && <p role="alert">{editor.changed}</p>}
          {error && <p role="alert">{error}</p>}
          <div data-part="actions">
            <button disabled={busy} onClick={() => stop(false)}>
              {w.cancel}
            </button>
            <button
              disabled={busy || stale}
              onClick={async () => {
                if (await send(command(data, "stop"))) stop(false);
              }}
            >
              {w.stop}
            </button>
          </div>
        </Decision>
      )}
      {dialog && run.waiting?.reason !== "introduction_binding_lost" && (
        <Decision
          title={actions[dialog]}
          onClose={() => {
            if (!busy) show(undefined);
          }}
        >
          <p>{w.again}</p>
          {stale && (
            <p role="alert">
              {editor.changed}{" "}
              <button disabled={!choices.some((s) => s.key === stage)} onClick={() => remember(run.rev)}>
                {errors.confirm} · {choices.find((s) => s.key === stage)?.title}
              </button>
            </p>
          )}
          <label>
            {w.stage}
            <select value={stage} onChange={(e) => pick(e.target.value)}>
              {choices.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            {w.note}
            <textarea rows={4} value={note} onChange={(e) => edit(e.target.value)} />
          </label>
          {error && <p role="alert">{error}</p>}
          <div data-part="actions">
            <button disabled={busy} onClick={() => show(undefined)}>
              {w.cancel}
            </button>
            <button
              disabled={busy || stale || !choices.some((s) => s.key === stage) || (dialog === "return" && !note.trim())}
              onClick={submit}
            >
              {actions[dialog]}
            </button>
          </div>
        </Decision>
      )}
    </div>
  </>
  );
}
