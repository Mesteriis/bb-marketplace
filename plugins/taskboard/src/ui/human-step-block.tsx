import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { HumanStep } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

/** A step an agent asked the owner to do: shown on its task with a Mark done button that wakes the agent's thread. */
export function HumanStepBlock({ taskId, api, notify, onChanged }: { taskId: string; api: TaskboardApi; notify: Notify; onChanged?: () => void }) {
  const [step, setStep] = useState<HumanStep | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  const load = useCallback(async () => {
    if (!api.getHumanStep) return;
    try { setStep(await api.getHumanStep(taskId)); } catch (error) { notifyRef.current("error", messageOf(error)); }
  }, [api, taskId]);
  useEffect(() => { void load(); }, [load]);

  if (step === null || !api.completeHumanStep) return null;
  const done = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.completeHumanStep!({ taskId, ...(note.trim() === "" ? {} : { note }) });
      setStep(result.step);
      notifyRef.current(result.notified ? "success" : "info", result.notified ? "The agent was told" : "Marked done, but the agent's thread could not be reached");
      onChanged?.();
    } catch (error) { notifyRef.current("error", messageOf(error)); }
    finally { setBusy(false); }
  };
  return <div className="flex flex-col gap-2 rounded border border-border p-3 text-xs" aria-label="Step for you">
    {step.state === "waiting" ? <>
      <span className="font-medium">An agent is waiting for you to do this</span>
      <p className="whitespace-pre-wrap break-words">{step.instruction}</p>
      <textarea aria-label="Note for the agent" className="rounded-md border border-input bg-transparent px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" rows={2} placeholder="Optional note for the agent" value={note} onChange={(event) => setNote(event.target.value)} />
      <Button size="sm" disabled={busy} onClick={() => void done()}>Mark done</Button>
    </> : <>
      <span className="font-medium">Done by you</span>
      {step.note !== null && <p className="whitespace-pre-wrap break-words">{step.note}</p>}
      {!step.notified && <>
        <p className="text-muted-foreground">The agent's thread could not be reached.</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void done()}>Notify again</Button>
      </>}
    </>}
  </div>;
}
