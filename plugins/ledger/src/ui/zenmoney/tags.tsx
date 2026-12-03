import { useAction } from "../expense-reconciliation/controls.ts";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import type { ZenmoneyTabProps } from "./index.tsx";

/** ZenMoney tags as category hints: below the owner's labels and rules, above the defaults. */
export function TagsTab({ view, mapTag }: ZenmoneyTabProps) {
  const action = useAction();
  if (!view.tags.length) return <EmptyState>Теги появятся после первой синхронизации.</EmptyState>;
  const titles = new Map(view.tags.map(tag => [tag.id, tag.title]));
  const expense = view.categories.filter(row => row.type === "expense");
  const income = view.categories.filter(row => row.type === "income");
  return <div className="ledger-zenmoney-tab">
    <p className="ledger-zenmoney-note">Тег подсказывает категорию операции, если её не задали вы сами или правило. Стартовое
      соответствие — категория с тем же названием.</p>
    {action.feedback}
    <DataTable label="Теги ZenMoney" columns={[
      { key: "tag", label: "Тег ZenMoney" }, { key: "category", label: "Категория Ledger" }, { key: "source", label: "Откуда" },
    ]} groups={[{ id: "tags", rows: view.tags.map(tag => ({
      id: tag.id,
      cells: {
        tag: <span className="ledger-zenmoney-lines">
          <span>{tag.title}</span>
          {tag.parent && titles.get(tag.parent) && <span className="ledger-zenmoney-muted">в «{titles.get(tag.parent)}»</span>}
        </span>,
        category: <select aria-label={`Категория для тега «${tag.title}»`} value={tag.category ?? ""} disabled={action.busy}
          onChange={event => action.run(() => mapTag(tag.id, event.target.value || null))}>
          <option value="">Без подсказки</option>
          <optgroup label="Расходы">{expense.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
          <optgroup label="Доходы">{income.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
        </select>,
        source: tag.source === "owner" ? "Выбрано вами" : tag.category ? "По названию" : "—",
      },
    })) }]} />
  </div>;
}
