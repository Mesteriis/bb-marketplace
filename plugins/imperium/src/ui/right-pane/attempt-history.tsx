// Попытки задачи (P4-06): текущая — с наибольшим номером, прежние по убыванию; заменённый исполнитель помечен.
import type { ReactNode } from "react";
import type { AttemptRow, UseExecutorThread } from "./ports.ts";
import type { RightTranslator } from "./tab-frame.tsx";
import { RoleObservationDetails } from "./role-observation.tsx";

const executorOf = (t: RightTranslator, attempt: AttemptRow): string => {
  const name = attempt.assignee === "unknown" ? t("right.noData") : (attempt.assignee?.name ?? t("right.attempt.unassigned"));
  return attempt.replaced ? `${name} (${t("right.attempt.replaced")})` : name;
};

function stateOf(t: RightTranslator, attempt: AttemptRow): string {
  if (attempt.stopUnproven === true) return t("right.attempt.stopUnproven");
  if (attempt.withdrawn === true) return t("right.attempt.withdrawn");
  if (attempt.executionState === "dispatching" && attempt.threadRef !== null) return t("right.attempt.awaitingAction");
  return (t as (key: string) => string)(`status.execution.${attempt.executionState}`);
}

/** The thread of an attempt (T1553): the owner follows the work there and answers the executor. */
function ExecutorThread({ t, threadId, useThread }: { readonly t: RightTranslator; readonly threadId: string; readonly useThread: UseExecutorThread }) {
  const { waits, open } = useThread(threadId);
  return (
    <div data-part="thread">
      {waits ? <p role="status"><b>{t("right.thread.waits")}</b></p> : null}
      <button type="button" onClick={open}>{t("right.thread.open")}</button>
    </div>
  );
}

function threadOf(t: RightTranslator, { threadRef, ownThread }: AttemptRow, useThread: UseExecutorThread | undefined): ReactNode {
  return !ownThread || threadRef === null || useThread === undefined ? null
    : <ExecutorThread key={threadRef.threadId} t={t} threadId={threadRef.threadId} useThread={useThread} />;
}

function facts(t: RightTranslator, attempt: AttemptRow, compact: boolean): ReactNode {
  const { nodeId, hostId, threadRef } = attempt;
  return (
    <dl>
      <dt>{t("right.attempt.number")}</dt><dd>{attempt.attemptNo}</dd>
      <dt>{t("right.attempt.state")}</dt><dd><span data-part="badge">{stateOf(t, attempt)}</span></dd>
      <dt>{t("right.attempt.assignee")}</dt><dd>{executorOf(t, attempt)}</dd>
      {attempt.roleVersion && <>
        <dt>{t("right.attempt.roleVersion")}</dt><dd>{attempt.roleVersion.version}</dd>
        <dt>{t("right.attempt.profileRevision")}</dt><dd>{attempt.roleVersion.profileRevisionId}</dd>
      </>}
      {compact ? null : <>
        <dt>{t("right.attempt.place")}</dt><dd>{`${nodeId} / ${hostId ?? t("right.attempt.serverPlaced")}`}</dd>
        <dt>{t("right.attempt.thread")}</dt><dd>{threadRef === null ? t("right.noData") : `${threadRef.nodeId} / ${threadRef.threadId}`}</dd>
      </>}
    </dl>
  );
}

export function AttemptHistory({ t, attempts, useThread, compact = false }: {
  readonly compact?: boolean;
  readonly t: RightTranslator;
  readonly attempts: readonly AttemptRow[];
  /** Absent: BB gave no way to the thread, only its identifier is shown. */
  readonly useThread?: UseExecutorThread | undefined;
}) {
  const [current, ...previous] = [...attempts].sort((a, b) => b.attemptNo - a.attemptNo);
  if (current === undefined) return <p data-part="meta">{t("right.attempt.none")}</p>;
  return (
    <>
      <div data-part="current-attempt">
        <h4>{t("right.attempt.current")}</h4>
        <div data-attempt={current.attemptId}>
          {facts(t, current, compact)}
          {current.roleObservation && <RoleObservationDetails t={t} observation={current.roleObservation} />}
          {threadOf(t, current, useThread)}
        </div>
      </div>
      {previous.length === 0 ? null : (
        <div>
          <h4>{t("right.attempt.previous")}</h4>
          <ul>
            {previous.map((attempt) => (
              <li key={attempt.attemptId} data-attempt={attempt.attemptId}>
                {`${attempt.attemptNo} · ${executorOf(t, attempt)}`}
                <span data-part="meta">{stateOf(t, attempt)}</span>
                {attempt.roleVersion && <p>{t("right.attempt.roleVersion")} {attempt.roleVersion.version} · {t("right.attempt.profileRevision")} {attempt.roleVersion.profileRevisionId}</p>}
                {attempt.roleObservation && <RoleObservationDetails t={t} observation={attempt.roleObservation} />}
                {threadOf(t, attempt, useThread)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
