import { useState } from "react";
import type { RulePreview } from "../../core/irpf/contract.ts";
import type { LowValueRuleInput } from "../../core/irpf/low-value.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps } from "./index.tsx";
import { euroField } from "./model.ts";

/** «Порог escaso valor»: versions in time; an asset takes the one in force on its day; closed periods never change. */
export function RulesBlock({ rules, previewRule, saveRule, removeRule }: IrpfScreenProps) {
  const [open, setOpen] = useState(false);
  return <section className="ledger-irpf-block" aria-label="Порог escaso valor">
    <h2>Порог escaso valor</h2>
    <p className="ledger-irpf-muted">Новое средство до порога за единицу списывается сразу, не больше годового лимита (ст. 12.3.e LIS).
      Версия выбирается по дате ввода средства, а не по сегодняшней; версия не переписывается — изменение задаётся новой версией.
      При годовом лимите средства идут по дате ввода, затем по порядку добавления в реестр; сверх лимита средство
      амортизируется по таблице целиком. Порог módulos 601,01 € — другой режим.</p>
    {rules.status === "loading" && <p role="status">Загрузка версий порога…</p>}
    {rules.status === "error" && <Notice tone="error">{rules.message}</Notice>}
    {rules.status === "ready" && <>
      {rules.value.closedThrough && <p className="ledger-irpf-muted">Закрыто по {formatDay(rules.value.closedThrough)} (поданные 130 и 100,
        закрытые годы): их вычеты не меняются. Версия с более ранней даты — только с «применить с даты» не раньше
        {" "}{formatDay(rules.value.firstOpenDay!)}.</p>}
      <DataTable label="Версии порога escaso valor" columns={[
        { key: "from", label: "Действует с" }, { key: "unit", label: "За единицу", align: "end" }, { key: "cap", label: "Лимит в год", align: "end" },
        { key: "source", label: "Источник" }, { key: "by", label: "Кем задано" }, { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "rules", rows: rules.value.rows.map(rule => ({
        id: rule.id,
        cells: {
          from: <span className="ledger-irpf-lines"><span>{formatDay(rule.effectiveFrom)}</span>
            {rule.appliedFrom && <span className="ledger-irpf-muted">версия с {formatDay(rule.from)}</span>}</span>,
          unit: <span className="ledger-irpf-amount">{amount(rule.unitLimitMinor, "EUR")}</span>,
          cap: <span className="ledger-irpf-amount">{amount(rule.annualCapMinor, "EUR")}</span>,
          source: rule.source, by: rule.setBy === "law" ? "закон" : "владелец",
          action: rule.setBy === "owner" ? <RemoveRule id={rule.id} from={rule.effectiveFrom} remove={removeRule} /> : "—",
        },
      })) }]} />
      <div className="ledger-irpf-actions">
        <Button aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Свернуть" : "Добавить версию порога"}</Button>
      </div>
      {open && <RuleForm previewRule={previewRule} saveRule={saveRule} done={() => setOpen(false)} />}
    </>}
  </section>;
}

function RemoveRule({ id, from, remove }: { id: string; from: string; remove(id: string): Promise<void> }) {
  const action = useAction();
  return <span className="ledger-irpf-lines ledger-irpf-end">
    <Button rank="quiet" disabled={action.busy} aria-label={`Убрать версию с ${formatDay(from)}`} onClick={() => void action.run(() => remove(id))}>Убрать</Button>
    {action.feedback}
  </span>;
}

function RuleForm({ previewRule, saveRule, done }: Pick<IrpfScreenProps, "previewRule" | "saveRule"> & { done(): void }) {
  const action = useAction();
  const [from, setFrom] = useState<string>();
  const [applied, setApplied] = useState<string>();
  const [unit, setUnit] = useState("");
  const [cap, setCap] = useState("25 000");
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<RulePreview>();
  const changed = () => setPreview(undefined);
  function rule(): LowValueRuleInput {
    if (!from) throw new Error("Укажите дату, с которой действует версия.");
    const unitMinor = euroField(unit);
    const capMinor = euroField(cap);
    if (!unitMinor || unitMinor === "0" || !capMinor || capMinor === "0") throw new Error("Укажите порог за единицу и годовой лимит в евро.");
    if (!source.trim()) throw new Error("Укажите источник: норма, письмо gestoría.");
    return { from, appliedFrom: applied ?? null, unitLimitMinor: unitMinor, annualCapMinor: capMinor, source: source.trim(), setBy: "owner" };
  }
  return <form className="ledger-irpf-form" aria-label="Новая версия порога" onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (!preview) {
        setPreview(await previewRule(rule()));
        return;
      }
      await saveRule(rule());
      done();
    });
  }}>
    <FieldGrid>
      <Field label="Действует с">{control => <DateField {...control} onChange={value => { setFrom(value); changed(); }} />}</Field>
      <Field label="Применить с даты" hint="Если версия начинается в закрытом периоде">{control =>
        <DateField {...control} onChange={value => { setApplied(value); changed(); }} />}</Field>
      <Field label="Порог за единицу, €" hint="Без вычитаемого IVA">{control => <input {...control} value={unit} inputMode="decimal"
        onChange={event => { setUnit(event.target.value); changed(); }} />}</Field>
      <Field label="Лимит в год, €">{control => <input {...control} value={cap} inputMode="decimal"
        onChange={event => { setCap(event.target.value); changed(); }} />}</Field>
      <Field label="Источник" wide>{control => <input {...control} value={source} maxLength={500}
        onChange={event => { setSource(event.target.value); changed(); }} />}</Field>
    </FieldGrid>
    {preview && <Notice tone={preview.ok ? "info" : "warning"} label="Что изменит версия">{preview.text}</Notice>}
    <div className="ledger-irpf-actions">
      <Button rank={preview?.ok ? "primary" : "secondary"} type="submit" disabled={action.busy || (preview !== undefined && !preview.ok)}>
        {preview?.ok ? "Добавить версию" : "Показать эффект"}</Button>
    </div>
    {action.feedback}
  </form>;
}
