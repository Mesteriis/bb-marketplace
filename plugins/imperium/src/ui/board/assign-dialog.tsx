// The choice of who takes a task (P4-05): one pair of profile and node out of those the port allows.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import type { AssignList, AssignOption, BoardActionsPort, BoardTask, ServerNode } from "../ports.ts";
import type { UiStore } from "../state/view-state.ts";
import type { BoardCommands } from "./board-commands.ts";
import type { BoardTranslator } from "./card.tsx";
import { rosterT } from "../roster/text.ts";
import { DialogFrame } from "./dialog.tsx";
import { serverLabel } from "./filters.tsx";
import { FormReport, useSubmission } from "./outcome.tsx";
import { Fresh } from "./task-form.tsx";

/** undefined: asked; null: the list did not come. */
export function useOptions(port: Pick<BoardActionsPort, "assignOptions">, taskId: string) {
  const [options, setOptions] = useState<AssignList | null | undefined>(undefined);
  const load = useCallback(() => {
    setOptions(undefined);
    new Promise<AssignList>((resolve) => resolve(port.assignOptions(taskId))).then(
      // A reply that is no list is a failed read, with the same way to ask again.
      (list) => setOptions(Array.isArray(list) ? list : null),
      () => setOptions(null),
    );
  }, [port, taskId]);
  useEffect(load, [load]);
  return { options, load };
}

/** The list comes late: the first pair takes the focus from «cancel», not from a place the user went to meanwhile. */
export function useFirstPairFocus(options: AssignList | null | undefined): RefObject<HTMLFormElement | null> {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const at = document.activeElement as HTMLElement;
    if (options?.length && (at === document.body || at.dataset["part"] === "cancel")) form.current?.querySelector("input")?.focus();
  }, [options]);
  return form;
}

/** Profiles that cannot be read and pairs left out by the limit, as numbers. */
function ListNotes({ t, options }: { readonly t: BoardTranslator; readonly options: AssignList }) {
  const { corrupt = 0, total = options.length } = options;
  return (
    <>
      {corrupt === 0 ? null : <p role="status">{t("board.assign.corrupt", { count: corrupt })}</p>}
      {total <= options.length ? null : <p role="status">{t("board.assign.truncated", { shown: options.length, total })}</p>}
    </>
  );
}

/** A pair by what it is, not by its place in a list that is read again (D1057). */
export const pairKey = ({ profileRevisionId, nodeId, hostId }: AssignOption): string => `${profileRevisionId}\n${nodeId}\n${hostId}`;

export function Choice({ t, options, nodes = [], chosen, onChoose, onRetry }: {
  readonly t: BoardTranslator;
  readonly options: AssignList | null | undefined;
  /** They name the node of a pair; without them its identifier is shown. */
  readonly nodes?: readonly ServerNode[];
  readonly chosen: string | null;
  readonly onChoose: (key: string) => void;
  readonly onRetry: () => void;
}) {
  const name = useId();
  if (options === undefined) return <p role="status">{t("common.loading")}</p>;
  if (options === null) return <div role="alert"><p>{t("board.assign.failed")}</p><button type="button" onClick={onRetry}>{t("common.retry")}</button></div>;
  if (options.length === 0) return <><p>{t("board.assign.empty")}</p><ListNotes t={t} options={options} /></>;
  return (
    <fieldset>
      <legend>{t("board.assign.pairs")}</legend>
      {options.map((option) => (
        <label key={pairKey(option)}>
          <input type="radio" name={name} checked={chosen === pairKey(option)} onChange={() => onChoose(pairKey(option))} />
          {t("board.assign.option", { profile: option.profileName, node: serverLabel(t, nodes.find((n) => n.nodeId === option.nodeId), option.nodeId), host: option.hostId })}
        </label>
      ))}
      <ListNotes t={t} options={options} />
    </fieldset>
  );
}

export function AssignDialog({ t, store, port, commands, opened, current, nodes, onClose, onDone }: {
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly port: BoardActionsPort;
  readonly commands: BoardCommands;
  /** The row when the window opened and the row now. */
  readonly opened: BoardTask;
  readonly current: BoardTask;
  /** The nodes of the snapshot: they name the node of a pair. */
  readonly nodes: readonly ServerNode[];
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const { options, load } = useOptions(port, opened.taskId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [base, setBase] = useState(opened);
  const form = useFirstPairFocus(options);
  const submission = useSubmission(commands, opened.taskId, onDone);
  const stale = current.rev > base.rev && !submission.busy;
  const option = options?.find((one) => pairKey(one) === chosen);
  const ready = option !== undefined && !submission.busy;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const { connection: link, reconnects } = store.get();
    const command = {
      name: "task.assign" as const, scope: { task: opened.taskId }, expectedRev: base.rev,
      payload: { profile_revision_id: option.profileRevisionId, assignee_node_id: option.nodeId, assignee_host_id: option.hostId },
    };
    submission.send({ key: opened.taskId, command, row: current, link, reconnects });
  };
  return (
    <DialogFrame title={t("board.assign.title", { id: opened.taskId })} onClose={onClose}>
      <form ref={form} onSubmit={onSubmit}>
        <Choice t={t} options={options} nodes={nodes} chosen={chosen} onChoose={setChosen} onRetry={load} />
        {stale ? <Fresh t={t} text={t("board.assign.fresh", { assignee: current.assignee?.name || t("board.unassigned") })} onTake={() => setBase(current)} /> : null}
        {base.assignee && !!options?.length && <p role="status">{rosterT("roster.model.reassign")}</p>}
        <FormReport t={t} shown={submission.shown} offline={submission.offline} />
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" aria-disabled={!ready}>{t("board.assign.submit")}</button>
        </div>
      </form>
    </DialogFrame>
  );
}
