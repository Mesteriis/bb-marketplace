// A click on a card selects the task in the store,
// where the right panel reads it.
import { ExecutorLink } from "../s1/executor-advice.tsx";
import { useContext, useState } from "react";
import type { RightPanePort } from "../right-pane/ports.ts";
import { TaskWindow } from "./task-window.tsx";
import { RefreshControl } from "./refresh-control.tsx";
import { Board } from "../board/board.tsx";
import { FirstAction } from "./project-picker.tsx";
import type { UiStore } from "../state/view-state.ts";
import type { DataPorts } from "./data-ports.ts";

export function BoardArea({ store, data, now, details }: { readonly details?: RightPanePort | undefined; readonly store: UiStore; readonly data: DataPorts; readonly now?: (() => number) | undefined }) {
  const navigate = useContext(ExecutorLink);
  const [opened, setOpened] = useState(false);
  const inspect = (id: string) => {
    store.selectTask(id);
    setOpened(true);
  };
  return (
    <>
      <Board refresh={data.refresh && <RefreshControl refresh={data.refresh} />} emptyAction={<FirstAction store={store} port={data.projects} actions={data.actions} />} inspect={details && inspect} store={store} port={data.board} actions={data.actions} steps={data.steps} onOpenTask={store.selectTask} now={now} />
      {opened && details ? <ExecutorLink.Provider value={navigate && (target => { setOpened(false); navigate(target); })}>
        <TaskWindow store={store} port={details} steps={data.steps} close={() => setOpened(false)} />
      </ExecutorLink.Provider> : null}
    </>
  );
}
