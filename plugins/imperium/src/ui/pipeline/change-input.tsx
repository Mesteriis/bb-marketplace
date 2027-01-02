import { finishStartedWords } from "../i18n/ru/pipeline.ts";
import { SCHEME_PIPELINE } from "../../core/domain/project-scheme.ts";
import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { useState } from "react";
import { MAX_CHANGE_TEXT } from "../../core/domain/pipeline-change.ts";
import type { Controls } from "./manage-menu.tsx";

export function ChangeInput({ controls }: { controls: Controls }) {
  const [open, show] = useState(false);
  const [text, edit] = useState("");
  const { run } = controls.data;
  // Знакомство и составление схемы принимают только отчёты своих стадий.
  if (run.pipelineId === INTRODUCTION_PIPELINE || run.pipelineId === SCHEME_PIPELINE || !["running", "paused", "waiting_owner"].includes(run.state)) return null;
  if (!open) return <button disabled={controls.busy} onClick={() => show(true)}>Изменить заявку</button>;
  return <form className="if-prompt" onSubmit={async event => {
    event.preventDefault();
    if (!text.trim() || controls.busy) return;
    if (await controls.send({ name: "change.create", scope: { campaign: run.runId }, payload: { text: text.trim() } })) {
      edit("");
      show(false);
    }
  }}>
    <label>Что изменить в заявке
      <textarea aria-label="Что изменить в заявке" value={text} onChange={event => edit(event.target.value)} rows={3}
        maxLength={MAX_CHANGE_TEXT} disabled={controls.busy} />
    </label>
    {run.finishStarted && <small>{finishStartedWords.edit}</small>}
    <div className="ip-actions">
      <button type="submit" className="ip-primary" disabled={controls.busy || !text.trim()}>Отправить на разбор</button>
      <button type="button" disabled={controls.busy} onClick={() => show(false)}>Закрыть</button>
    </div>
  </form>;
}
