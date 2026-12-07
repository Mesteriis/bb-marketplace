// A zone question answered where the owner sees it, in the banner or in the
// side panel. Answers are staged, never sent: each change writes the item's
// answer lines into the thread's composer draft through the answer sheet
// (ui/answerSheet.ts, the same path replies' forms use) and tells the server
// the answer sits in the draft (zone_stage). The owner sends with BB's send
// button. With no composer for the thread nothing is staged.
import { useCallback, useState } from "react";
import { useComposers, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { zoneAnswerLines } from "../core/zone-answers";
import { sheetFor, useAnswerComposers, useBlockAnswers } from "../ui/answerSheet";
import type { rpcContract } from "./contract";
import { emptyValues, missingRequired, type FieldValue, type FieldValues } from "./question-logic";
import { QuestionFields } from "./question-fields";
import type { Item } from "./schema";
import type { ItemState, StoredView } from "./store";

/** The answer sheet's block for one zone item. */
export function zoneBlock(viewId: number, itemId: string): string {
  return `zone:${viewId}:${itemId}`;
}

function readValues(selection: unknown): FieldValues | null {
  if (typeof selection !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(selection);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as FieldValues) : null;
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
}

export function AnswerQuestion({ threadId, stored, item, state, onUpdated }: AnswerQuestionProps) {
  const rpc = useRpc<typeof rpcContract>();
  useAnswerComposers(useComposers());
  const fields = item.question?.fields ?? [];
  const block = zoneBlock(stored.id, item.id);
  const sheet = sheetFor(threadId);
  const answers = useBlockAnswers(sheet, block);
  const entry = answers.staged.get(item.id);
  const [local, setLocal] = useState<FieldValues>(() => emptyValues(fields));
  const [noComposer, setNoComposer] = useState(false);
  // The sheet holds what was staged, so the banner row and the panel show the same ticks.
  const values = readValues(entry?.selection) ?? local;
  const position = stored.view.sections.flatMap((section) => section.items).findIndex((candidate) => candidate.id === item.id);

  const fail = useCallback((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)), []);

  const onChange = (fieldId: string, value: FieldValue) => {
    const next = { ...values, [fieldId]: value };
    setLocal(next);
    if (!answers.composer) {
      setNoComposer(true);
      return;
    }
    setNoComposer(false);
    const text = zoneAnswerLines(item.title, fields, next);
    if (text !== "" && missingRequired(fields, next).length === 0) {
      sheet.stage({ block, question: item.id, message: `zone:${stored.id}`, reply: null, fence: 0, position: Math.max(position, 0), text, selection: JSON.stringify(next) });
      rpc.call("zone_stage", { viewId: stored.id, itemId: item.id, draft: text }).then((updated) => onUpdated?.(updated), fail);
    } else if (entry !== undefined) {
      sheet.withdraw(block, item.id);
      rpc.call("zone_unstage", { viewId: stored.id, itemId: item.id }).then((updated) => onUpdated?.(updated), fail);
    }
  };

  if (state === "done") return <p className="text-xs text-muted-foreground">Answered</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <QuestionFields fields={fields} values={values} onChange={onChange} />
      {noComposer ? (
        <p role="status" className="text-xs text-muted-foreground">
          Open the thread to answer
        </p>
      ) : state === "staged" || entry !== undefined ? (
        <p role="status" className="text-xs text-muted-foreground">
          Answer in draft. Send your message to answer.
        </p>
      ) : null}
    </div>
  );
}
