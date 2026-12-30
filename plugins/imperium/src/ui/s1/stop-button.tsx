import { useState } from "react";
import type { StepPort } from "../ports.ts";
import { useConfirmPhrased } from "../owner/confirm-mode.ts";
import { ConfirmWindow } from "./confirm-window.tsx";
import { stepsOf } from "./step-commands.ts";
import type { StepReading } from "./step-read.ts";
import { stopCommand } from "./step-table.ts";
import type { S1Translator } from "./text.ts";

/** «Остановить попытку» (D1047): there only while the attempt can be stopped. */
export function StopButton({ t, port, reading, tabIndex }: { readonly t: S1Translator; readonly port: StepPort; readonly reading: StepReading; readonly tabIndex?: number | undefined }) {
  const { seen, stoppable, busy, screen } = reading;
  const phrased = useConfirmPhrased();
  /** What the owner saw when he pressed: the confirmation sends exactly that. */
  const [asked, setAsked] = useState<{ readonly send: () => void; readonly opener: HTMLButtonElement } | null>(null);
  if (!stoppable || seen?.attemptId == null) return null;
  const { target, attemptId, phase } = seen;
  const send = (guarded?: boolean) => stepsOf(port).send(stopCommand(target, attemptId), phase, screen, guarded);
  const close = () => {
    asked?.opener.focus();
    setAsked(null);
  };
  return (
    <>
      <button type="button" data-part="stop" tabIndex={tabIndex} aria-disabled={busy}
        onClick={(event) => {
          if (busy) return;
          if (phrased) send(true);
          else setAsked({ send: () => send(), opener: event.currentTarget });
        }}>
        {t("s1.stop.button")}
      </button>
      {asked === null ? null : <ConfirmWindow t={t} title={t("s1.stop.title")} onClose={close} onConfirm={() => { asked.send(); close(); }} />}
    </>
  );
}
