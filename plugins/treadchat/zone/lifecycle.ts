// What becomes of a staged zone answer after it is in the draft: it is
// answered when the draft is sent, the item opens again when the owner erases
// the answer, and it leaves the draft when the agent withdraws the question.
// `staleEntries` is the pure rule; `useZoneLifecycle` wires it to the answer
// sheet and the zone RPCs. The banner mounts it, so it runs whether or not a
// question is on screen.
import { useCallback, useEffect, useState } from "react";
import { useComposers, useRpc } from "@get-bb/plugin-sdk/app";
import { orderEntries } from "../core/answers";
import { parseZoneBlock } from "../core/zone-answers";
import { sheetFor, useAnswerComposers, type SheetEntry } from "../ui/answerSheet";
import type { rpcContract } from "./contract";
import { viewFor, type StoredView } from "./store";
import { reportFailure } from "./use-zone";

/** The note the banner shows for an answer the agent's withdrawal took out of the draft. */
export interface WithdrawnNote {
  readonly block: string;
  readonly title: string;
}

/**
 * Entries whose question the server no longer holds for the owner. `withdrawn`:
 * the item is gone (the view was withdrawn, or republished without it) or the
 * agent withdrew it. `finished`: it is done or dismissed already (another
 * window, say), so its answer has no place in the draft. An entry whose item
 * is open or staged is left alone, as is any entry that is not the zone's.
 */
export function staleEntries(
  entries: readonly SheetEntry[],
  views: readonly StoredView[],
  threadId: string,
): { withdrawn: SheetEntry[]; finished: SheetEntry[] } {
  const withdrawn: SheetEntry[] = [];
  const finished: SheetEntry[] = [];
  for (const entry of entries) {
    const ref = parseZoneBlock(entry.block);
    if (ref === null) continue;
    const original = views.find((view) => view.id === ref.viewId);
    const stored = original === undefined ? null : viewFor(original, threadId);
    const present = stored?.view.sections.some((section) => section.items.some((item) => item.id === ref.itemId)) ?? false;
    const state = stored?.items[ref.itemId]?.state ?? "open";
    if (!present || state === "withdrawn") withdrawn.push(entry);
    else if (state === "done" || state === "dismissed") finished.push(entry);
  }
  return { withdrawn, finished };
}

export function useZoneLifecycle(
  threadId: string | null,
  views: readonly StoredView[],
  loaded: boolean,
  replace: (view: StoredView) => void,
): { notes: WithdrawnNote[]; dismissNote: (block: string) => void } {
  const rpc = useRpc<typeof rpcContract>();
  useAnswerComposers(useComposers());
  const sheet = threadId === null ? null : sheetFor(threadId);
  const [notes, setNotes] = useState<WithdrawnNote[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (sheet === null) return;
    const stopTicking = sheet.subscribe(() => setTick((value) => value + 1));
    const stopListening = sheet.onSettled(({ sent, erased }) => {
      const refs = (entries: readonly SheetEntry[]) => entries.flatMap((entry) => parseZoneBlock(entry.block) ?? []).map(({ viewId, itemId }) => ({ viewId, itemId }));
      const answered = refs(orderEntries(sent));
      if (answered.length > 0) rpc.call("zone_answered", { items: answered }).then((result) => result.views.forEach(replace), reportFailure);
      for (const ref of refs(erased)) rpc.call("zone_unstage", ref).then(replace, reportFailure);
    });
    return () => {
      stopTicking();
      stopListening();
    };
  }, [sheet, rpc, replace]);

  // The server's state wins over the sheet: nothing is reconciled before it has been read once.
  useEffect(() => {
    if (sheet === null || threadId === null || !loaded) return;
    const { withdrawn, finished } = staleEntries(sheet.entriesOf("zone:"), views, threadId);
    if (withdrawn.length === 0 && finished.length === 0) return;
    sheet.discard([...withdrawn, ...finished].map((entry) => entry.block));
    if (withdrawn.length > 0) {
      setNotes((current) => [...current.filter((note) => !withdrawn.some((entry) => entry.block === note.block)), ...withdrawn.map((entry) => ({ block: entry.block, title: entry.text.split("\n")[0] ?? "" }))]);
    }
  }, [sheet, threadId, views, loaded, tick]);

  const dismissNote = useCallback((block: string) => setNotes((current) => current.filter((note) => note.block !== block)), []);
  return { notes, dismissNote };
}
