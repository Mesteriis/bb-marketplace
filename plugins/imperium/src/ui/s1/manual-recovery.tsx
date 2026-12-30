import { rejectDraft, ReturnToWork } from "../board/return-action.tsx";
import { OpenQuestion } from "../board/waiting.tsx";
import type { StepPort } from "../ports.ts";
import { stepsOf } from "./step-commands.ts";
import type { StepReading } from "./step-read.ts";
import { StopButton } from "./stop-button.tsx";
import type { S1Translator } from "./text.ts";

/** Возврат и подготовка перепуска гасят старый тред. После подтверждения пуск предлагает обычная кнопка шага. */
export function ManualRecovery({ t, port, reading, tabIndex }: {
  readonly t: S1Translator; readonly port: StepPort; readonly reading: StepReading; readonly tabIndex: number | undefined;
}) {
  const { seen, screen, busy } = reading;
  if (seen === undefined || seen.attemptId === null) return null;
  const { target, phase, attemptId, threadId } = seen;
  const send = (note?: string) => stepsOf(port).send(rejectDraft(target, note, attemptId), phase, screen);
  return <>
    <OpenQuestion id={threadId} tabIndex={tabIndex} label={t("s1.step.openThread")} />
    <button type="button" tabIndex={tabIndex} aria-disabled={busy} onClick={() => { if (!busy) send(); }}>{t("s1.step.prepareRelaunch")}</button>
    <ReturnToWork key={attemptId} taskId={target.id} busy={busy} onSend={send} tabIndex={tabIndex} />
    <StopButton t={t} port={port} reading={reading} tabIndex={tabIndex} />
  </>;
}
