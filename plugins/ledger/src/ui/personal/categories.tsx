import { useState } from "react";
import type { Category, CategoryType } from "../../core/personal/categories.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Field } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import type { PersonalScreenProps } from "./index.tsx";

export function CategoriesTab(props: PersonalScreenProps) {
  const { categories } = props;
  const [name, setName] = useState("");
  const [type, setType] = useState<CategoryType>("expense");
  const action = useAction();
  return <div className="ledger-personal-tab">
    <form className="ledger-inline-form" aria-label="Новая категория" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        await props.createCategory(name.trim(), type);
        setName("");
        return "Категория добавлена.";
      });
    }}>
      <Field label="Новая категория">{control => <input {...control} value={name} maxLength={60} onChange={event => setName(event.target.value)} />}</Field>
      <Field label="Тип">{control => <select {...control} value={type} onChange={event => setType(event.target.value as CategoryType)}>
        <option value="expense">Расход</option><option value="income">Доход</option>
      </select>}</Field>
      <Button rank="primary" type="submit" disabled={action.busy || !name.trim()}>Добавить</Button>
    </form>
    {action.feedback}
    {categories.status === "loading" && <p role="status">Загрузка категорий…</p>}
    {categories.status === "error" && <Notice tone="error">{categories.message}</Notice>}
    {categories.status === "ready" && <CategoryTable {...props} list={categories.value} />}
  </div>;
}

function CategoryTable({ list, renameCategory, hideCategory }: PersonalScreenProps & { list: readonly Category[] }) {
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const action = useAction();
  const row = (category: Category) => ({
    id: category.id, muted: category.hidden,
    cells: {
      name: category.name,
      state: category.hidden ? "Скрыта" : category.builtin ? "Стартовая" : "Своя",
      controls: <span className="ledger-personal-actions ledger-personal-row-actions">
        <Button rank="quiet" aria-expanded={editing === category.id} aria-label={`Переименовать «${category.name}»`}
          onClick={() => { setEditing(editing === category.id ? undefined : category.id); setName(category.name); }}>Переименовать</Button>
        <Button rank="quiet" disabled={action.busy} aria-label={`${category.hidden ? "Показать" : "Скрыть"} «${category.name}»`}
          onClick={() => action.run(() => hideCategory(category.id, !category.hidden))}>{category.hidden ? "Показать" : "Скрыть"}</Button>
      </span>,
    },
    detail: editing === category.id ? <form className="ledger-inline-form" aria-label="Переименование категории" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        await renameCategory(category.id, name.trim());
        setEditing(undefined);
      });
    }}>
      <Field label="Название">{control => <input {...control} value={name} maxLength={60} onChange={event => setName(event.target.value)} />}</Field>
      <Button rank="primary" type="submit" disabled={action.busy || !name.trim()}>Сохранить</Button>
      <Button rank="quiet" onClick={() => setEditing(undefined)}>Отмена</Button>
    </form> : undefined,
  });
  return <>
    {action.feedback}
    <DataTable label="Категории" columns={[
      { key: "name", label: "Название" }, { key: "state", label: "Состояние" }, { key: "controls", label: "Действия", align: "end" },
    ]} groups={[
      { id: "expense", label: "Расходы", rows: list.filter(item => item.type === "expense").map(row) },
      { id: "income", label: "Доходы", rows: list.filter(item => item.type === "income").map(row) },
    ]} />
  </>;
}
