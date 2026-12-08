// A zone question answered where the owner sees it, in the banner or in the
// side panel. Answers are staged, never sent: each change writes the item's
// answer lines into the thread's composer draft through the answer sheet
// (ui/answerSheet.ts, the same path replies' forms use) and tells the server
// the answer sits in the draft (zone_stage). The owner sends with BB's send
// button. With no composer for the thread nothing is staged.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { zoneAnswerLines, zoneBlockId } from "../core/zone-answers";
import { sheetFor, useBlockAnswers } from "../ui/answerSheet";
import type { rpcContract } from "./contract";
import { SELECTION_FINGERPRINT, selectionFor } from "./fingerprint";
import { emptyValues, missingRequired, type FieldValue, type FieldValues } from "./question-logic";
import { QuestionFields } from "./question-fields";
import type { Item } from "./schema";
import type { ItemState, StoredView } from "./store";

/** The answer sheet's block for one zone item. */
export const zoneBlock = zoneBlockId;

function readValues(selection: unknown): FieldValues | null {
  if (typeof selection !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(selection);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const { [SELECTION_FINGERPRINT]: _fingerprint, ...values } = parsed as Record<string, unknown>;
    return values as FieldValues;
  } catch {
    return null;
  }
}

export interface AnswerQuestionProps {
  threadId: string;
  stored: StoredView;
  item: Item;
  state: ItemState;
  /** The server's view after staging or unstaging, so the zone shows the new state at once. */
  onUpdated?: (stored: StoredView) => void;
  /** Leave out the line saying the answer is in the draft: the surface says it itself. */
  hideDraftNote?: boolean;
}

/** How long typing pauses before a text, number, date or list answer is staged. */
export const SETTLE_MS = 400;

export function AnswerQuestion({ threadId, stored, item, state, onUpdated, hideDraftNote = false }: AnswerQuestionProps) {
  const rpc = useRpc<typeof rpcContract>();
  const fields = item.question?.fields ?? [];
  const block = zoneBlock(stored.id, item.id);
  const sheet = sheetFor(threadId);
  const answers = useBlockAnswers(sheet, block);
  const entry = answers.staged.get(item.id);
  const [local, setLocal] = useState<FieldValues>(() => emptyValues(fields));
  // An answer typed but not yet staged: what the owner sees is what they typed.
  const [unsettled, setUnsettled] = useState(false);
  const [noComposer, setNoComposer] = useState(false);
  // The sheet holds what was staged, so the banner row and the panel show the same ticks.
  const staged = entry === undefined ? null : readValues(entry.selection);
  const values = unsettled || staged === null ? local : staged;
  // What was staged stays in the fields when the answer leaves the draft: the owner can send it again.
  useEffect(() => {
    if (staged !== null && !unsettled) setLocal(staged);
  }, [entry?.selection, unsettled]);
  const position = stored.view.sections.flatMap((section) => section.items).findIndex((candidate) => candidate.id === item.id);

  const fail = useCallback((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)), []);

  /** Writes the answer into the draft, or takes it out when it is empty or lacks a required field. */
  const settle = (next: FieldValues) => {
    setUnsettled(false);
    // The server says this question no longer waits (withdrawn, dismissed, answered): nothing to stage.
    if (state !== "open" && state !== "staged") return;
    if (!answers.composer) {
      setNoComposer(true);
      return;
    }
    setNoComposer(false);
    const text = zoneAnswerLines(item.title, fields, next);
    if (text !== "" && missingRequired(fields, next).length === 0) {
      sheet.stage({ block, question: item.id, message: `zone:${stored.id}`, reply: null, fence: 0, position: Math.max(position, 0), text, selection: selectionFor(next, item) });
      rpc.call("zone_stage", { viewId: stored.id, itemId: item.id, draft: text }).then((updated) => onUpdated?.(updated), fail);
    } else if (entry !== undefined || state === "staged") {
      // The server may hold a staged answer the sheet no longer has (after a reload).
      if (entry !== undefined) sheet.withdraw(block, item.id);
      rpc.call("zone_unstage", { viewId: stored.id, itemId: item.id }).then((updated) => onUpdated?.(updated), fail);
    }
  };

  // The latest answer and settle, for the timer and for leaving the field.
  const pending = useRef<{ values: FieldValues; timer: ReturnType<typeof setTimeout> } | null>(null);
  const settleRef = useRef(settle);
  settleRef.current = settle;
  const flush = useCallback(() => {
    const waiting = pending.current;
    if (waiting === null) return;
    clearTimeout(waiting.timer);
    pending.current = null;
    settleRef.current(waiting.values);
  }, []);
  // Leaving (the item moved on, the tab closed) does not lose what was typed.
  useEffect(() => flush, [flush]);

  const onChange = (fieldId: string, value: FieldValue) => {
    const next = { ...values, [fieldId]: value };
    setLocal(next);
    if (pending.current !== null) clearTimeout(pending.current.timer);
    const choice = fields.find((field) => field.id === fieldId)?.type;
    if (choice === "single" || choice === "multi") {
      pending.current = null;
      settle(next);
      return;
    }
    setUnsettled(true);
    pending.current = { values: next, timer: setTimeout(flush, SETTLE_MS) };
  };

  if (state === "done") return <p className="text-xs text-muted-foreground">Answered</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2" onBlur={flush}>
      <QuestionFields fields={fields} values={values} onChange={onChange} />
      {noComposer ? (
        <p role="status" className="text-xs text-muted-foreground">
          Open the thread to answer
        </p>
      ) : hideDraftNote ? null : state === "staged" || entry !== undefined ? (
        <p role="status" className="text-xs text-muted-foreground">
          Answer in draft. Send your message to answer.
        </p>
      ) : null}
    </div>
  );
}
