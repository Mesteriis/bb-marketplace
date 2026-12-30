// D1212: тред прежней попытки возврата ещё не остановлен. Задача говорит об этом прямо и даёт два выхода: открыть тред и
// остановить там либо отменить задачу. Кнопки «Остановить» у прежней попытки нет, поэтому её и не советуют.
import { createContext, useContext, useState } from "react";
import { CancelNotices, inProgress, useCancellations } from "../board/cancellations.tsx";
import { boardT } from "../board/card.tsx";
import type { StepPort } from "../ports.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { ConfirmWindow } from "./confirm-window.tsx";
import type { TaskSeen } from "./task-facts.ts";
import type { S1Translator } from "./text.ts";

/** Сторона BB, открывающая тред: окно и правые вкладки подают её свои деревья (T1553). */
export const ExecutorThreadContext = createContext<UseExecutorThread | undefined>(undefined);

function OpenThread({ t, threadId, useThread, tabIndex }: { readonly t: S1Translator; readonly threadId: string; readonly useThread: UseExecutorThread; readonly tabIndex: number | undefined }) {
  const { open } = useThread(threadId);
  return <button type="button" tabIndex={tabIndex} onClick={open}>{t("s1.previous.open")}</button>;
}

/** Как идёт остановка: пока обычная, это не тревога и не вина BB (T1552). */
function StopWords({ t, previousThread: { refused, overdue } }: { readonly t: S1Translator; readonly previousThread: NonNullable<TaskSeen["previousThread"]> }) {
  const failed = refused || overdue;
  return (
    <>
      <p data-part="step-note" role={failed ? "alert" : "status"}>{t(failed ? "s1.previous.working" : "s1.previous.stopping")}</p>
      {refused ? <p data-part="step-note" role="alert">{t("s1.previous.refused")}</p> : null}
    </>
  );
}

export function PreviousThread({ t, port, seen, tabIndex }: {
  readonly t: S1Translator;
  readonly port: StepPort;
  readonly seen: TaskSeen;
  readonly tabIndex?: number | undefined;
}) {
  const useThread = useContext(ExecutorThreadContext);
  const cancels = useCancellations(port);
  const [asking, setAsking] = useState(false);
  const { previousThread, target: { id } } = seen;
  if (previousThread === undefined) return null;
  const answer = cancels.state.get(id);
  const cancel = () => {
    setAsking(false);
    cancels.start(id);
  };
  return (
    <div data-part="previous-thread">
      <StopWords t={t} previousThread={previousThread} />
      {useThread === undefined
        ? <p data-part="step-note">{t("s1.previous.unnamed", { thread: previousThread.threadId })}</p>
        : <OpenThread t={t} threadId={previousThread.threadId} useThread={useThread} tabIndex={tabIndex} />}
      {port.cancel === undefined ? null : (
        <button type="button" tabIndex={tabIndex} aria-disabled={inProgress(answer)}
          onClick={() => { if (!inProgress(answer)) setAsking(true); }}>{t("s1.previous.cancel")}</button>
      )}
      {asking ? <ConfirmWindow t={t} title={boardT("board.confirm.cancel")} onClose={() => setAsking(false)} onConfirm={cancel} /> : null}
      <CancelNotices t={boardT} state={new Map(answer === undefined ? [] : [[id, answer]])} onClose={cancels.close} />
    </div>
  );
}
