import { useState } from "react";
import type { Category } from "../../core/personal/categories.ts";
import type { SettableSphere } from "../../core/personal/label.ts";
import { checkRule, RuleError, type RuleBody } from "../../core/personal/rules.ts";
import { minorUnits, useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { DetailColumn } from "../kit/detail-column.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import type { PersonalScreenProps, RulePreview, RuleView } from "./index.tsx";
import { actionText, categoryName, conditionText, settableSpheres, sphereLabels } from "./model.ts";

type Props = PersonalScreenProps & { draft?: Partial<RuleBody>; clearDraft(): void };

export function RulesTab(props: Props) {
  const { rules, categories, operations, draft } = props;
  const [editing, setEditing] = useState<string | "new" | undefined>(draft ? "new" : undefined);
  // Outcomes of an applied preview or a confirmed change: told here, as the row (or the whole table) may be gone.
  const [outcome, setOutcome] = useState<string>();
  const list = categories.status === "ready" ? categories.value : [];
  const accounts = operations.status === "ready" ? operations.value.accounts : [];
  const title = (id: string) => accounts.find(row => row.id === id)?.title ?? id;
  const close = () => {
    setEditing(undefined);
    props.clearDraft();
  };
  return <div className="ledger-personal-tab">
    <div className="ledger-personal-toolbar">
      <p className="ledger-personal-note">Первое подходящее правило размечает новую операцию при импорте. К прошлым операциям
        правило применяется только по кнопке, ручная разметка не меняется.</p>
      <Button rank="primary" aria-expanded={editing === "new"} onClick={() => editing === "new" ? close() : setEditing("new")}>Новое правило</Button>
    </div>
    {editing === "new" && <RuleForm {...props} catalog={list} initial={draft} close={close}
      save={async body => { await props.createRule(body); return true; }} />}
    {outcome && <p className="ledger-feedback" role="status">{outcome}</p>}
    {rules.status === "loading" && <p role="status">Загрузка правил…</p>}
    {rules.status === "error" && <Notice tone="error">{rules.message}</Notice>}
    {rules.status === "ready" && rules.value.broken.length > 0 && <BrokenRules {...props} broken={rules.value.broken} />}
    {rules.status === "ready" && (rules.value.rules.length
      ? <RuleTable {...props} list={rules.value.rules} catalog={list} title={title} editing={editing} setEditing={setEditing}
        setOutcome={setOutcome} />
      : <EmptyState>Правил пока нет.</EmptyState>)}
  </div>;
}

/** Stored rules that no longer pass the checks: they label nothing; the owner can only delete them. */
function BrokenRules({ broken, deleteRule }: Props & { broken: readonly { id: string; text: string }[] }) {
  const action = useAction();
  return <Notice tone="warning" label="Неисправные правила">
    <p className="ledger-personal-strong">Эти правила не проходят проверку и ничего не размечают. Удалите их и заведите заново.</p>
    <ul className="ledger-personal-list">{broken.map(row => <li key={row.id}>
      <span className="ledger-personal-words">«{row.text || "без условия"}»</span>{" "}
      <Button rank="quiet" disabled={action.busy} aria-label={`Удалить неисправное правило «${row.text}»`}
        onClick={() => action.run(() => deleteRule(row.id))}>Удалить</Button>
    </li>)}</ul>
    {action.feedback}
  </Notice>;
}

function RuleTable(props: Props & { list: readonly RuleView[]; catalog: readonly Category[]; title(id: string): string;
  editing?: string; setEditing(id: string | undefined): void; setOutcome(text: string | undefined): void }) {
  const { list, catalog, title, editing, setEditing, setOutcome } = props;
  const [preview, setPreview] = useState<RulePreview>();
  // A change or removal that relabels earlier operations waits for the owner's confirmation.
  const [pending, setPending] = useState<{ id: string; body: RuleBody | null; count: number }>();
  const action = useAction();
  const order = list.map(row => row.id);
  const move = (index: number, by: number) => {
    const next = [...order];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return action.run(() => props.reorderRules(next));
  };
  return <>
    {action.feedback}
    {pending && <ConfirmDialog title={pending.body ? "Изменить правило?" : "Удалить правило?"} busy={action.busy}
      confirm={pending.body ? "Изменить и пересчитать" : "Удалить и пересчитать"} onCancel={() => setPending(undefined)}
      onConfirm={() => action.run(async () => {
        if (pending.body) await props.updateRule(pending.id, pending.body);
        else await props.deleteRule(pending.id);
        setPending(undefined);
        setEditing(undefined);
        setOutcome(`Разметка пересчитана: ${pending.count}.`);
      })}>
      <p>Операций, размеченных этим правилом, у которых изменится сфера или категория: {pending.count}. Они перейдут к
        другому подходящему правилу или к разметке по умолчанию; ручная разметка останется.</p>
    </ConfirmDialog>}
    {/* The wide dashboard, W7: on a wide screen the rule's form or preview stands in a column beside the table. */}
    <DetailColumn label="Выбранное правило" hint="Нажмите «Изменить» или «Применить к прошлым» в строке правила: здесь встанут его форма или предпросмотр.">
    <DataTable label="Правила разметки" columns={[
      { key: "order", label: "№" }, { key: "condition", label: "Условие" }, { key: "action", label: "Действие" },
      { key: "controls", label: "Действия", align: "end" },
    ]} groups={[{ id: "rules", rows: list.map((rule, index) => ({
      id: rule.id,
      cells: {
        order: String(index + 1),
        condition: conditionText(rule, title),
        action: actionText(rule, catalog),
        controls: <span className="ledger-personal-actions ledger-personal-row-actions">
          <Button rank="quiet" aria-label={`Поднять правило ${index + 1}`} disabled={action.busy || index === 0} onClick={() => move(index, -1)}>↑</Button>
          <Button rank="quiet" aria-label={`Опустить правило ${index + 1}`} disabled={action.busy || index === list.length - 1}
            onClick={() => move(index, 1)}>↓</Button>
          <Button rank="quiet" aria-expanded={preview?.ruleId === rule.id} disabled={action.busy}
            onClick={() => preview?.ruleId === rule.id ? setPreview(undefined)
              : action.run(async () => setPreview(await props.previewRule(rule.id)))}>Применить к прошлым</Button>
          <Button rank="quiet" aria-expanded={editing === rule.id} onClick={() => setEditing(editing === rule.id ? undefined : rule.id)}>Изменить</Button>
          <Button rank="quiet" disabled={action.busy} onClick={() => action.run(async () => {
            const count = await props.ruleImpact(rule.id, null);
            if (count) setPending({ id: rule.id, body: null, count });
            else await props.deleteRule(rule.id);
          })}>Удалить</Button>
        </span>,
      },
      detail: editing === rule.id
        ? <RuleForm {...props} catalog={catalog} initial={rule} close={() => setEditing(undefined)}
          save={async body => {
            const count = await props.ruleImpact(rule.id, body);
            if (count) {
              setPending({ id: rule.id, body, count });
              return false;
            }
            await props.updateRule(rule.id, body);
            return true;
          }} />
        : preview?.ruleId === rule.id ? <PreviewPanel {...props} preview={preview} catalog={catalog}
          done={text => { setPreview(undefined); setOutcome(text); }} /> : undefined,
      detailTitle: `Правило № ${index + 1}`,
    })) }]} />
    </DetailColumn>
  </>;
}

const excludedText = { transfer: "переводы между своими", client_payment: "оплаты клиентов по сверке", salary: "зарплата по листкам",
  expense: "расходы Ledger" } as const;

function PreviewPanel({ preview, catalog, applyRule, done }: PersonalScreenProps & { preview: RulePreview;
  catalog: readonly Category[]; done(outcome?: string): void }) {
  const action = useAction();
  return <div className="ledger-personal-panel" role="group" aria-label="Предпросмотр правила">
    {preview.excluded?.length ? <p className="ledger-personal-muted">Правило не тронет: {preview.excluded.map(row =>
      `${excludedText[row.reason]} — ${row.count}`).join(", ")}.</p> : null}
    {preview.count
      ? <>
        <p className="ledger-personal-strong">Изменится операций: {preview.count}</p>
        <ul className="ledger-personal-list">{preview.byCategory.map(row =>
          <li key={`${row.sphere}:${row.category}`}>{[row.sphere ? sphereLabels[row.sphere] : null,
            row.category ? categoryName(catalog, row.category) : null].filter(Boolean).join(" · ")} — {row.count}</li>)}</ul>
        <div className="ledger-personal-actions">
          <Button rank="primary" disabled={action.busy} onClick={() => action.run(async () => {
            const changed = await applyRule(preview.ruleId, preview.token);
            done(`Правило применено: ${changed}.`);
          })}>Применить к {preview.count}</Button>
          <Button rank="quiet" disabled={action.busy} onClick={() => done()}>Отмена</Button>
        </div>
      </>
      : <p>Прошлых операций, которые изменит это правило, нет.</p>}
    {action.feedback}
  </div>;
}

function RuleForm({ initial, catalog, operations, close, save }: Props & { initial?: Partial<RuleBody>;
  catalog: readonly Category[]; close(): void; save(body: RuleBody): Promise<boolean> }) {
  const accounts = operations.status === "ready" ? operations.value.accounts : [];
  const major = (minor?: string) => minor ? `${minor.slice(0, -2) || "0"},${minor.padStart(3, "0").slice(-2)}` : "";
  const [value, setValue] = useState({
    kind: initial?.match?.kind ?? "contains", text: initial?.match?.text ?? "", account: initial?.account ?? "",
    sign: initial?.sign ?? "", currency: initial?.currency ?? "", min: major(initial?.minMinor), max: major(initial?.maxMinor),
    sphere: initial?.action?.sphere ?? "", category: initial?.action?.category ?? "", reason: initial?.action?.reason ?? "",
  });
  const action = useAction();
  const set = (change: Partial<typeof value>) => setValue(current => ({ ...current, ...change }));
  function body(): RuleBody {
    const bound = (text: string) => text.trim() ? minorUnits(text, 2, 18) : undefined;
    const result: RuleBody = {
      match: { kind: value.kind as "contains" | "pattern", text: value.text.trim() },
      action: { ...(value.sphere ? { sphere: value.sphere as SettableSphere } : {}), ...(value.category ? { category: value.category } : {}),
        ...(value.sphere === "excluded" && value.reason.trim() ? { reason: value.reason.trim() } : {}) },
    };
    if (value.account) result.account = value.account;
    if (value.sign) result.sign = value.sign as "debit" | "credit";
    if (value.currency) result.currency = value.currency;
    const min = bound(value.min);
    const max = bound(value.max);
    if (min) result.minMinor = min;
    if (max) result.maxMinor = max;
    if (!result.match.text) throw new Error("Укажите текст условия.");
    // The server's checks, here first, so the form names the problem (an empty pattern variant, an empty action).
    try {
      checkRule({ ...result, id: "draft" });
    } catch (error) {
      if (error instanceof RuleError) throw new Error(error.message);
      throw error;
    }
    return result;
  }
  return <form className="ledger-personal-panel" aria-label="Правило разметки" onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (await save(body())) close();
    });
  }}>
    <FieldGrid>
      <Field label="Условие">{control => <select {...control} value={value.kind} onChange={event => set({ kind: event.target.value as "contains" })}>
        <option value="contains">Описание содержит</option><option value="pattern">Шаблон</option>
      </select>}</Field>
      <Field label={value.kind === "pattern" ? "Шаблон" : "Подстрока"}
        hint={value.kind === "pattern" ? "«*» — любые символы, «|» — или; без учёта регистра." : "Без учёта регистра."}>{control =>
        <input {...control} value={value.text} maxLength={200} onChange={event => set({ text: event.target.value })} />}</Field>
      <Field label="Счёт">{control => <select {...control} value={value.account} onChange={event => set({ account: event.target.value })}>
        <option value="">Любой</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select>}</Field>
      <Field label="Знак">{control => <select {...control} value={value.sign} onChange={event => set({ sign: event.target.value })}>
        <option value="">Любой</option><option value="debit">Списание</option><option value="credit">Поступление</option>
      </select>}</Field>
      <Field label="Валюта">{control => <select {...control} value={value.currency} onChange={event => set({ currency: event.target.value })}>
        <option value="">Любая</option><option value="EUR">EUR</option><option value="USD">USD</option><option value="RUB">RUB</option>
      </select>}</Field>
      <Field label="Сумма от">{control => <input {...control} inputMode="decimal" value={value.min} onChange={event => set({ min: event.target.value })} />}</Field>
      <Field label="Сумма до">{control => <input {...control} inputMode="decimal" value={value.max} onChange={event => set({ max: event.target.value })} />}</Field>
      <Field label="Поставить сферу">{control => <select {...control} value={value.sphere} onChange={event => set({ sphere: event.target.value })}>
        <option value="">Не менять</option>
        {settableSpheres.map(item => <option key={item} value={item}>{sphereLabels[item]}</option>)}
      </select>}</Field>
      <Field label="Поставить категорию">{control => <select {...control} value={value.category} onChange={event => set({ category: event.target.value })}>
        <option value="">Не менять</option>
        <optgroup label="Расходы">{catalog.filter(row => row.type === "expense" && (!row.hidden || row.id === value.category))
          .map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
        <optgroup label="Доходы">{catalog.filter(row => row.type === "income" && (!row.hidden || row.id === value.category))
          .map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
      </select>}</Field>
      {value.sphere === "excluded" && <Field label="Причина" hint="Например: возмещено, ошибка банка.">{control =>
        <input {...control} value={value.reason} maxLength={200} onChange={event => set({ reason: event.target.value })} />}</Field>}
    </FieldGrid>
    <div className="ledger-personal-actions">
      <Button rank="primary" type="submit" disabled={action.busy}>Сохранить правило</Button>
      <Button rank="quiet" disabled={action.busy} onClick={close}>Отмена</Button>
    </div>
    {action.feedback}
  </form>;
}
