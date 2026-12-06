import { useState } from "react";
import type { AssetGroup } from "../../core/irpf/assets.ts";
import type { AssetInput, AssetPreview, DeductionRow } from "../../core/irpf/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps } from "./index.tsx";
import { euroField, groupHint, groupOptions } from "./model.ts";
import { RulesBlock } from "./rules.tsx";

const money = (minor: string) => <span className="ledger-irpf-amount">{amount(minor, "EUR")}</span>;

/** «Основные средства»: the register with this year's depreciation, the candidates among expenses, adding by hand. */
export function AssetsBlock(props: IrpfScreenProps) {
  const { deductions } = props;
  const [open, setOpen] = useState<string>();
  if (deductions.status === "loading") return <p role="status">Загрузка основных средств…</p>;
  if (deductions.status === "error") return <Notice tone="error">{deductions.message}</Notice>;
  const view = deductions.value;
  const candidates = view.rows.filter(row => row.candidate);
  const close = () => setOpen(undefined);
  return <div className="ledger-irpf-block">
    <section className="ledger-irpf-block" aria-label="Реестр основных средств">
      <h2>Реестр основных средств</h2>
      <p className="ledger-irpf-muted">Tabla de amortización simplificada (Orden 27.03.1998): максимальный коэффициент группы, по дням
        в эксплуатации. Новое до порога escaso valor — целиком в году ввода (ст. 12.3.e LIS; версии порога — ниже).</p>
      {view.depreciation.length ? <DataTable label="Реестр основных средств" columns={[
        { key: "title", label: "Что" }, { key: "group", label: "Группа" }, { key: "start", label: "Ввод" },
        { key: "cost", label: "Стоимость", align: "end" }, { key: "year", label: `Амортизация ${view.year}`, align: "end" },
        { key: "left", label: "Остаток", align: "end" }, { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "assets", rows: view.depreciation.map(row => ({
        id: row.asset.id,
        cells: {
          title: <span className="ledger-irpf-lines"><span>{row.asset.title}</span>
            <span className="ledger-irpf-muted">{row.asset.source ? "из расхода Ledger" : "вручную"}{row.asset.isNew ? "" : " · б/у"}{row.asset.intangible ? " · нематериальный" : ""}</span></span>,
          group: <span className="ledger-irpf-lines"><span>{row.groupLabel}</span>
            <span className="ledger-irpf-muted">{row.method === "free" ? "escaso valor — целиком" : `${row.ratePercent} % · ${row.daysInService} из ${row.daysInYear} дн.`}</span>
            {row.note && <span className={row.conflict ? "ledger-irpf-check" : "ledger-irpf-muted"}>{row.note}</span>}
            {row.rule && <span className="ledger-irpf-muted">Правило: {row.rule}</span>}
            {row.overridden.length > 0 && <span className="ledger-irpf-muted">Перекрыто: {row.overridden.join("; ")}</span>}
            {row.asset.writeOff && <span className="ledger-irpf-muted">Решение закрытого периода зафиксировано {formatDay(row.asset.writeOff.frozenOn)}.</span>}</span>,
          start: formatDay(row.asset.inServiceOn), cost: money(row.asset.costMinor), year: money(row.yearMinor), left: money(row.leftMinor),
          action: <RemoveButton title={row.asset.title} remove={() => props.removeAsset(row.asset.id)} />,
        },
      })) }]} /> : <EmptyState>Основных средств пока нет: расходы вычитаются целиком.</EmptyState>}
      <div className="ledger-irpf-actions">
        <Button aria-expanded={open === "manual"} onClick={() => setOpen(current => current === "manual" ? undefined : "manual")}>
          {open === "manual" ? "Свернуть" : "Добавить вручную"}</Button>
      </div>
      {open === "manual" && <AssetForm {...props} row={null} done={close} />}
    </section>
    <RulesBlock {...props} />
    <section className="ledger-irpf-block" aria-label="Кандидаты в основные средства">
      <h2>Похоже на оборудование</h2>
      <p className="ledger-irpf-muted">Подсказка, не решение: расход становится основным средством только по вашей кнопке, после
        предпросмотра эффекта.</p>
      {candidates.length ? <DataTable label="Кандидаты в основные средства" columns={[
        { key: "date", label: "Дата" }, { key: "title", label: "Расход" }, { key: "irpf", label: "Расход IRPF", align: "end" },
        { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "candidates", rows: candidates.map(row => {
        const id = `${row.expense?.projectId}:${row.expense?.expenseId}`;
        return {
          id,
          cells: { date: formatDay(row.date), title: row.title, irpf: money(row.irpfMinor ?? "0"),
            action: <Button rank="quiet" aria-expanded={open === id} aria-label={`Амортизировать: ${row.title}`}
              onClick={() => setOpen(current => current === id ? undefined : id)}>{open === id ? "Свернуть" : "Амортизировать"}</Button> },
          detail: open === id ? <AssetForm {...props} row={row} done={close} /> : undefined,
        };
      }) }]} /> : <EmptyState>Кандидатов нет.</EmptyState>}
    </section>
  </div>;
}

function RemoveButton({ title, remove }: { title: string; remove(): Promise<void> }) {
  const action = useAction();
  return <span className="ledger-irpf-lines ledger-irpf-end">
    <Button rank="quiet" disabled={action.busy} aria-label={`Убрать из реестра: ${title}`} onClick={() => void action.run(remove)}>Убрать</Button>
    {action.feedback}
  </span>;
}

/** An asset from an expense (its cost is the expense's IRPF amount) or by hand; preview first, then the owner's call. */
function AssetForm({ row, previewAsset, saveAsset, done }: IrpfScreenProps & { row: DeductionRow | null; done(): void }) {
  const action = useAction();
  const [title, setTitle] = useState(row?.title ?? "");
  const [group, setGroup] = useState<AssetGroup>("information");
  const [day, setDay] = useState<string | undefined>(row?.date);
  const [isNew, setIsNew] = useState(true);
  const [intangible, setIntangible] = useState(false);
  const [cost, setCost] = useState("");
  const [preview, setPreview] = useState<AssetPreview>();
  const name = row ? `Основное средство из расхода: ${row.title}` : "Новое основное средство";
  function input(): AssetInput {
    if (!title.trim()) throw new Error("Укажите, что это.");
    if (!day) throw new Error("Укажите дату ввода.");
    const costMinor = row ? null : euroField(cost);
    if (!row && (costMinor === null || costMinor === "0")) throw new Error("Стоимость: сумма без IVA, вычтенного в 303.");
    return { id: null, title: title.trim(), group, inServiceOn: day, isNew, ...intangible ? { intangible } : {},
      source: row?.expense ? { projectId: row.expense.projectId, expenseId: row.expense.expenseId } : null, costMinor };
  }
  const changed = () => setPreview(undefined);
  return <form className="ledger-irpf-form" aria-label={name} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (!preview) {
        setPreview(await previewAsset(input()));
        return;
      }
      await saveAsset(input());
      done();
    });
  }}>
    <FieldGrid>
      <Field label="Что это">{control => <input {...control} value={title} required maxLength={255}
        onChange={event => { setTitle(event.target.value); changed(); }} />}</Field>
      <Field label="Дата ввода" hint="Puesta en funcionamiento">{control => <DateField {...control} defaultValue={day}
        onChange={value => { setDay(value); changed(); }} />}</Field>
      <Field label="Группа таблицы" wide hint={groupHint(group)}>{control => <select {...control} value={group}
        onChange={event => { setGroup(event.target.value as AssetGroup); changed(); }}>
        {groupOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>}</Field>
      {!row && <Field label="Стоимость, €" hint="Без IVA, вычтенного в 303">{control => <input {...control} value={cost} inputMode="decimal"
        onChange={event => { setCost(event.target.value); changed(); }} />}</Field>}
      <Field label="Состояние">{control => <select {...control} value={isNew ? "new" : "used"}
        onChange={event => { setIsNew(event.target.value === "new"); changed(); }}>
        <option value="new">Новое</option><option value="used">Б/у</option>
      </select>}</Field>
      <Field label="Вид" hint="Программа или лицензия — нематериальный: до 300 € целиком не списывается (ст. 12.3.e LIS)">{control =>
        <select {...control} value={intangible ? "intangible" : "tangible"} onChange={event => { setIntangible(event.target.value === "intangible"); changed(); }}>
          <option value="tangible">Материальный (оборудование)</option><option value="intangible">Нематериальный (программа, лицензия)</option>
        </select>}</Field>
    </FieldGrid>
    {preview?.warning && <Notice tone="warning" label="Возможен двойной вычет">{preview.warning}</Notice>}
    {preview && <Notice label="Эффект">{preview.text}</Notice>}
    <div className="ledger-irpf-actions">
      <Button rank={preview ? "primary" : "secondary"} type="submit" disabled={action.busy}>
        {!preview ? "Показать эффект" : row ? "Это оборудование — амортизировать" : "Добавить в реестр"}</Button>
    </div>
    {action.feedback}
  </form>;
}
