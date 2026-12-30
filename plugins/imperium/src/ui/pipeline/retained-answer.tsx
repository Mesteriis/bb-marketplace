import { useRef, useState } from "react";
import { words as w } from "../i18n/ru/pipeline.ts";
import type { SavedAnswer } from "./answer-state.ts";

type DraftList = ReadonlyMap<string, SavedAnswer>;

const draftStatus = {
  editing: "Вопрос изменился. Ваш ответ не отправлен.",
  unsent: "Ваш ответ не отправлен.",
  sending: "Отправка ответа ещё не подтверждена.",
  unknown: "Проверяем, дошёл ли ответ.",
  verified: "На вопрос ответили. Отправка вашего ответа не подтверждена.",
};

function CopyAnswer({ draft }: { draft: SavedAnswer }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [status, report] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.text);
      report(w.noteCopied);
    } catch {
      field.current?.select();
      report(w.copyManually);
    }
  }
  return <section className="ip-question-draft">
    <p role="status">{draftStatus[draft.phase]}</p>
    {draft.text && <>
      <label>Черновик ответа<textarea ref={field} rows={3} readOnly value={draft.text}/></label>
      <button type="button" onClick={() => void copy()}>{w.copyNote}</button>
      <span role="status">{status}</span>
    </>}
  </section>;
}

export function RetainedAnswers({ drafts, exclude = [] }: { drafts: DraftList; exclude?: readonly string[] }) {
  return Array.from(drafts, ([key, draft]) => (draft.text.trim() || draft.phase === "unknown" || draft.phase === "verified") && !exclude.includes(key)
    ? <CopyAnswer key={key} draft={draft}/> : null);
}
