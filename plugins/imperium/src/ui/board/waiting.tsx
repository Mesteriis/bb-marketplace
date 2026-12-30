import { useContext } from "react";
import type { WaitingRequest } from "../ports.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { ExecutorThreadContext } from "../s1/previous-thread.tsx";
import { boardT } from "./card.tsx";

export function WaitingLine({ waiting }: { waiting: WaitingRequest }) {
  const subject = waiting.kind === "approval" ? waiting.subject ?? "approval" : waiting.kind;
  const label = boardT(`board.waiting.${subject}`);
  const summary = [subject === "permission" && waiting.reason?.trim() ? "" : label, waiting.reason?.trim(), waiting.count > 1 ? boardT("board.waiting.more", { count: waiting.count - 1 }) : ""].filter(Boolean).join(" · ");
  return <p title={summary} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{summary}</p>;
}

function Open({ useThread, id, tabIndex, label }: { useThread: UseExecutorThread; id: string; tabIndex: number | undefined; label: string }) {
  const { open } = useThread(id);
  return <button type="button" data-part="step" data-primary tabIndex={tabIndex} onClick={open}>{label}</button>;
}

export function OpenQuestion({ id, tabIndex, label = boardT("board.waiting.open") }: { id: string | null; tabIndex: number | undefined; label?: string }) {
  const useThread = useContext(ExecutorThreadContext);
  return useThread && id ? <Open useThread={useThread} id={id} tabIndex={tabIndex} label={label} /> : null;
}
