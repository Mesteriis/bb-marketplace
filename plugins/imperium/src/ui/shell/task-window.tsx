// BB may hide the task tab even on a wide screen. Reuse its reads, actions and local-thread checks.
import { useContext, useLayoutEffect, useRef } from "react";
import type { StepPort } from "../ports.ts";
import type { RightPanePort } from "../right-pane/ports.ts";
import { leaveField } from "./escape.tsx";
import { rightT } from "../right-pane/tab-frame.tsx";
import { TaskTab } from "../right-pane/task-tab.tsx";
import { ExecutorThreadContext } from "../s1/previous-thread.tsx";
import type { UiStore } from "../state/view-state.ts";

const STYLE = `
dialog[data-part=task-window] {
  /* BB resets margins, and a modal without margin: auto stands in the corner. */
  margin: auto; width: min(42rem, 92vw); max-height: 85vh; padding: 1em;
  color: var(--foreground); background: var(--background); border: 1px solid var(--border); border-radius: 1em;
}
dialog[data-part=task-window]::backdrop { background: color-mix(in oklab, var(--background) 60%, transparent); backdrop-filter: blur(6px); }
dialog[data-part=task-window] > button { display: block; margin-left: auto; font: inherit; color: inherit; background: var(--muted); border: 0; border-radius: .6em; padding: .5em 1em; cursor: pointer; }
dialog[data-part=task-window] [data-imperium-right] { font-size: 1rem; }
`;

export function TaskWindow({ store, port, steps, close }: {
  readonly store: UiStore;
  readonly port: RightPanePort;
  readonly steps?: StepPort | undefined;
  readonly close: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const useThread = useContext(ExecutorThreadContext);
  // BB opens the thread in a split beside this pane. A modal left open would make that split inert.
  const useSplit = useThread && function useSplit(threadId: string) {
    const thread = useThread(threadId);
    return { waits: thread.waits, open: () => { close(); thread.open(); } };
  };
  useLayoutEffect(() => {
    const dialog = box.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog data-part="task-window" ref={box} aria-label={rightT("right.tab.task")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || leaveField(event) || box.current?.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <style>{STYLE}</style>
      <button type="button" onClick={close}>{rightT("common.close")}</button>
      <TaskTab compact store={store} port={port} steps={steps} useThread={useSplit} />
    </dialog>
  );
}
