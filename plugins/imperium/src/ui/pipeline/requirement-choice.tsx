import { useId } from "react";
import type { RequirementChoice, RequirementPatch } from "../../core/domain/requirement-choice.ts";
import type { Controls } from "./manage-menu.tsx";
import { usePlace } from "./place.ts";

const TITLE = "Существенный выбор";
const REASONS = { access: "Доступ", deletion: "Удаление данных", cost: "Стоимость", scenario: "Сценарии продукта" } as const;

type Baseline = NonNullable<NonNullable<Controls["data"]["productQuestion"]>["baseline"]>;

function itemText(item: Omit<Baseline[number], "id">) {
  return [item.title, item.check && `Проверка — ${item.check}`, item.expected && `Ожидается — ${item.expected}`].filter(Boolean).join(" · ");
}

function PatchSummary({ patch, before }: { patch: RequirementPatch; before: Baseline[number] | undefined }) {
  if (!("title" in patch)) return <small>Уйдёт {patch.id}{before && ` · ${itemText(before)}`}</small>;
  return <small>{before ? "Изменится" : "Добавится"} {patch.id} · {itemText(patch)}
    {before && <small>Сейчас · {itemText(before)}</small>}
  </small>;
}

export function RequirementAssumptions({ items }: { items: readonly string[] | undefined }) {
  if (!items?.length) return null;
  return <section><h4>Что решил сам</h4>{items.map((item, index) => <p key={index}>{item}</p>)}</section>;
}

function Options({ group, value, choose, baseline }: { group: RequirementChoice; value?: string | undefined;
  choose: (value: string) => void; baseline: Baseline }) {
  const name = useId();
  return <fieldset>
    <legend>{REASONS[group.reasonKind]} · {group.affectedR.join(", ")}</legend>
    {group.alternatives.map(({ id, label, consequence, patch }) => <label key={id}>
      <input type="radio" name={name} value={id} checked={value === id} onChange={() => choose(id)} />
      {" "}{label}{id === group.recommendation ? " · рекомендуем" : ""}
      <small>{consequence}</small>
      {patch.map(change => <PatchSummary key={change.id} patch={change} before={baseline.find(row => row.id === change.id)} />)}
    </label>)}
    <p>{group.why}</p>
  </fieldset>;
}

export function RequirementChoiceForm({ data, busy, send }: Pick<Controls, "data" | "busy" | "send">) {
  const [draft, setDraft] = usePlace("requirementChoice", undefined);
  const question = data.productQuestion;
  const stamp = question && JSON.stringify([data.run.runId, question.id, question.rev, question.head]);
  const picked = draft?.stamp === stamp ? draft?.picked ?? {} : {};
  const previous = draft && draft.stamp !== stamp && <p role="status">Прежний выбор не отправлен. {draft.labels.join(" · ")}</p>;
  if (!question || !stamp) return <>{previous}<RequirementAssumptions items={data.requirementAssumptions} /></>;
  const selections = question.groups.map((_, index) => picked[index]);
  const complete = selections.every((id) => typeof id === "string");
  return <section id="product-question" tabIndex={-1}>
    <h3>{TITLE}</h3>
    {previous}
    <RequirementAssumptions items={question.assumptions} />
    <form className="ip-question" aria-label={TITLE} onSubmit={(event) => {
      event.preventDefault();
      if (busy || !complete) return;
      void send({
        name: "question.answer", scope: { campaign: data.run.runId }, expectedRev: question.rev,
        payload: { question_id: question.id, shown_head: question.head, selections },
      }).then(answer => { if (answer) setDraft(current => current?.stamp === stamp ? undefined : current); });
    }}>
      {question.groups.map((group, index) => <Options key={group.affectedR.join(",")} group={group}
        value={picked[index]} baseline={question.baseline ?? []} choose={(id) => {
          const next = { ...picked, [index]: id };
          const labels = question.groups.flatMap((entry, i) => entry.alternatives.find(option => option.id === next[i])?.label ?? []);
          setDraft({ stamp, picked: next, labels });
        }} />)}
      <button className="ip-primary" type="submit" disabled={busy || !complete}>{busy ? "Сохраняем выбор" : "Подтвердить выбор"}</button>
    </form>
  </section>;
}
