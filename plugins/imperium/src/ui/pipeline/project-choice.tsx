import { useEffect, useState } from "react";
import { CHOICE_LABELS, developmentBrief, recommendation, type Choice } from "../../core/domain/project-choice.ts";
import { actions } from "../i18n/ru/pipeline.ts";
import { Decision } from "../kit/decision.tsx";
import type { Controls } from "./manage-menu.tsx";

type Draft = { choice: Choice["choice"] | ""; source: string; note: string; integrate: boolean };
const hasSource = (choice: Draft["choice"]) => ["use", "fork", "absorb"].includes(choice);
const wantsWork = (draft: Draft) => draft.choice !== "" && draft.choice !== "decline" && (draft.choice !== "use" || draft.integrate);
const consequences: Record<Draft["choice"], string> = {
  "": "",
  use: "Будет инструкция по подключению. Проект не создаётся.",
  fork: "Репозиторий будет скопирован, для продукта появится заявка «Разработка».",
  absorb: "Будет создан проект и заявка «Разработка» для переноса нужных частей.",
  own: "Будет создан проект с нуля и заявка «Разработка».",
  decline: "Причина отказа сохранится в итоге. Проект не создаётся.",
};

function choicePayload({ choice, source, note, integrate }: Draft, head: string): Choice | undefined {
  if (choice === "") return undefined;
  return {
    choice, shown_head: head,
    ...(hasSource(choice) && source.trim() ? { source } : {}),
    ...(note.trim() ? { note } : {}),
    ...(choice === "use" ? { integrate } : {}),
  };
}

function ChoiceFields({ draft, edit, busy }: { draft: Draft; edit: (draft: Draft) => void; busy: boolean }) {
  const { choice } = draft;
  return <>
    <label>Способ
      <select value={choice} disabled={busy} onChange={(e) => edit({ ...draft, choice: e.target.value as Choice["choice"] })}>
        <option value="" disabled>Выберите способ</option>
        {Object.entries(CHOICE_LABELS).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>
    </label>
    <p>{choice === "use" && draft.integrate ? "Будет создан проект и заявка «Разработка» для подключения." : consequences[choice]}</p>
    {hasSource(choice) && <label>{choice === "fork" ? "Абсолютный путь к репозиторию" : "Источник"}
      <input type="text" value={draft.source} maxLength={choice === "fork" ? 4096 : 500} disabled={busy} onChange={(e) => edit({ ...draft, source: e.target.value })} />
    </label>}
    {choice === "use" && <label><input type="checkbox" checked={draft.integrate} disabled={busy} onChange={(e) => edit({ ...draft, integrate: e.target.checked })} /> Нужна разработка для подключения</label>}
    <label>{choice === "decline" ? "Причина отказа" : "Замечание"}
      <textarea value={draft.note} rows={3} maxLength={4000} disabled={busy} onChange={(e) => edit({ ...draft, note: e.target.value })} />
    </label>
  </>;
}

const invalidChoice = (payload: Choice | undefined) => !payload || (payload.choice === "fork" && !payload.source) || (payload.choice === "decline" && !payload.note);

function ChoiceForm({ data, busy, error, send, close, shown, retryChoiceRead }: Controls & {
  close: () => void; shown: { head: string; rev: number };
}) {
  const [draft, edit] = useState<Draft>({ choice: "", source: "", note: "", integrate: false });
  const { run } = data;
  const payload = choicePayload(draft, shown.head);
  const work = wantsWork(draft);
  const material = run.projectChoice;
  const preview = work && material && payload ? developmentBrief(run.runId, payload, material, run.title) : "";
  const stale = run.rev !== shown.rev || run.resultHead !== shown.head;
  useEffect(() => {
    if (material || stale || !retryChoiceRead) return;
    retryChoiceRead(true);
    return () => retryChoiceRead(false);
  }, [material, stale, retryChoiceRead]);
  const enabled = [!busy, !stale, !invalidChoice(payload), material, !work || [...preview].length <= 16_000].every(Boolean);
  async function submit() {
    if (payload && await send({ name: "pipeline.run.choose", scope: { campaign: run.runId }, expectedRev: shown.rev, payload })) close();
  }
  return (
    <Decision title="Решение о новом проекте" onClose={() => { if (!busy) close(); }}>
      <ChoiceEvidence material={material} />
      <ChoiceFields draft={draft} edit={edit} busy={busy} />
      {work && material?.productPath && <p>Каталог продукта — {material.productPath}</p>}
      {preview && <details>
        <summary>Текст заявки «Разработка»</summary>
        <p>Обсуждение: {run.title}.</p>
        <pre style={previewStyle}>{preview.slice(preview.indexOf("\n") + 1)}</pre>
      </details>}
      {[...preview].length > 16_000 && <p role="alert">Текст заявки длиннее 16 000 знаков.</p>}
      {stale && <p role="alert">Итог изменился. Откройте выбор заново.</p>}
      {error && <p role="alert">{error}</p>}
      <div data-part="actions">
        <button disabled={busy} onClick={close}>Отмена</button>
        <button disabled={!enabled} onClick={submit}>Подтвердить выбор</button>
      </div>
    </Decision>
  );
}

const previewStyle = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "25vh", overflowY: "auto" } as const;

function ChoiceEvidence({ material }: { material: Controls["data"]["run"]["projectChoice"] }) {
  if (!material) return <p role="alert">Материалы итога пока не прочитаны. Повторяем чтение.</p>;
  const { candidate, weakSpot, rejected } = recommendation(material.brief);
  return <>
    <section>
      <h3>Рекомендация Штаба</h3>
      <p>{candidate || "Кандидат не указан."}</p>
      <p>{weakSpot ? `Слабое место: ${weakSpot}` : "Штаб не указал слабое место."}</p>
    </section>
    <section>
      <h3>Возражения оппонента</h3>
      {material.objections.length ? <ul>{material.objections.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p>Мнения нет.</p>}
    </section>
    <section>
      <h3>Отклонённые варианты</h3>
      {rejected.length ? <ul>{rejected.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p>По материалам Штаба отклонённых вариантов нет.</p>}
    </section>
    {material.compare && <details><summary>Сравнение</summary><pre style={previewStyle}>{material.compare}</pre></details>}
    {material.trial && <details><summary>Проба</summary><pre style={previewStyle}>{material.trial}</pre></details>}
  </>;
}

export function ProjectChoice(controls: Controls) {
  const [shown, show] = useState<{ head: string; rev: number }>();
  const { resultHead, rev } = controls.data.run;
  return <>
    <button className="ip-primary" disabled={controls.busy || !resultHead} onClick={() => { if (resultHead) show({ head: resultHead, rev }); }}>
      {actions.choose}
    </button>
    {shown && <ChoiceForm {...controls} shown={shown} close={() => show(undefined)} />}
  </>;
}
