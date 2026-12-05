import { useState } from "react";
import type { RulePreview } from "../../core/irpf/contract.ts";
import type { LowValueRuleInput } from "../../core/irpf/low-value.ts";
import { assetGroups, type AssetGroup } from "../../core/irpf/groups.ts";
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

const scopeText = (rule: { scope: "date" | "period"; from: string; until: string | null; effectiveFrom: string }) => rule.scope === "period"
  ? `по налоговому периоду ${rule.effectiveFrom.slice(0, 4)}${rule.until ? `–${rule.until.slice(0, 4)}` : " и далее"}`
  : `по дате ввода с ${formatDay(rule.effectiveFrom)}${rule.until ? ` по ${formatDay(rule.until)}` : ""}`;
const conditionText = { new: "новые", used: "б/у", any: "новые и б/у" } as const;
const sphereText = (sphere: LowValueRuleInput["sphere"]) =>
  `${sphere.groups ? sphere.groups.map(group => assetGroups[group].number).map(number => `группа ${number}`).join(", ") : "все группы"} · ${conditionText[sphere.condition]}`;

/** «Порог escaso valor»: versions in time; an asset takes the one in force on its day; closed periods never change. */
export function RulesBlock({ rules, previewRule, saveRule, removeRule }: IrpfScreenProps) {
  const [open, setOpen] = useState(false);
  return <section className="ledger-irpf-block" aria-label="Порог escaso valor">
    <h2>Порог escaso valor</h2>
    <p className="ledger-irpf-muted">Новое средство до порога за единицу списывается сразу, не больше годового лимита (ст. 12.3.e LIS).
      Версия действует по дате ввода средства или по налоговому периоду (году IRPF) его ввода, не по сегодняшней дате. Из
      действующих для средства выбирается версия с большим приоритетом — по основанию (lex specialis), а не по дате;
      одинаковый приоритет у пересекающихся версий — конфликт. Версия не переписывается — изменение задаётся новой.
      При годовом лимите средства идут по дате ввода, затем по порядку добавления в реестр; сверх лимита средство
      амортизируется по таблице целиком. Порог módulos 601,01 € — другой режим.</p>
    {rules.status === "loading" && <p role="status">Загрузка версий порога…</p>}
    {rules.status === "error" && <Notice tone="error">{rules.message}</Notice>}
    {rules.status === "ready" && <>
      {rules.value.closedThrough && <p className="ledger-irpf-muted">Закрыто по {formatDay(rules.value.closedThrough)} (поданные 130 и 100,
        закрытые годы): их вычеты не меняются. Версия с более ранней даты — только с «применить с даты» не раньше
        {" "}{formatDay(rules.value.firstOpenDay!)}.</p>}
      <DataTable label="Версии порога escaso valor" columns={[
        { key: "from", label: "Действие" }, { key: "unit", label: "За единицу", align: "end" }, { key: "cap", label: "Лимит в год", align: "end" },
        { key: "priority", label: "Приоритет" }, { key: "sphere", label: "Для каких" },
        { key: "source", label: "Источник" }, { key: "by", label: "Кем задано" }, { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "rules", rows: rules.value.rows.map(rule => ({
        id: rule.id,
        cells: {
          from: <span className="ledger-irpf-lines"><span>{scopeText(rule)}</span>
            {rule.appliedFrom && <span className="ledger-irpf-muted">применяется с {formatDay(rule.appliedFrom)}</span>}</span>,
          priority: <span className="ledger-irpf-lines"><span>{rule.priority}</span><span className="ledger-irpf-muted">{rule.priorityBasis}</span></span>,
          sphere: sphereText(rule.sphere),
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

/** What a form may start with: «Фискальный радар» fills it from a finding (its effect and publication as the basis). */
export type RuleFormStart = { scope: "date" | "period"; from: string | null; until: string | null; fromYear: string; untilYear: string;
  source: string; basis: string; priority?: string; unit?: string; cap?: string };

/** A new threshold version: preview first, saved only by the second button. `previewOnly` — the impact of a norm not in
 * force yet: no saving. */
export function RuleForm({ previewRule, saveRule, done, start, label = "Новая версия порога", previewOnly }: Pick<IrpfScreenProps, "previewRule" | "saveRule">
  & { done(): void; start?: RuleFormStart; label?: string; previewOnly?: boolean }) {
  const action = useAction();
  const [scope, setScope] = useState<"date" | "period">(start?.scope ?? "date");
  const [from, setFrom] = useState<string | undefined>(start?.from ?? undefined);
  const [until, setUntil] = useState<string | undefined>(start?.until ?? undefined);
  const [fromYear, setFromYear] = useState(start?.fromYear ?? "");
  const [untilYear, setUntilYear] = useState(start?.untilYear ?? "");
  const [applied, setApplied] = useState("");
  const [unit, setUnit] = useState(start?.unit ?? "");
  const [cap, setCap] = useState(start?.cap ?? "25 000");
  const [priority, setPriority] = useState(start?.priority ?? "1");
  const [basis, setBasis] = useState(start?.basis ?? "");
  const [groups, setGroups] = useState<readonly AssetGroup[]>([]);
  const [condition, setCondition] = useState<"new" | "used" | "any">("new");
  const [source, setSource] = useState(start?.source ?? "");
  const [preview, setPreview] = useState<RulePreview>();
  const changed = () => setPreview(undefined);
  const year = (text: string) => /^\d{4}$/u.test(text.trim()) ? text.trim() : null;
  function rule(): LowValueRuleInput {
    const unitMinor = euroField(unit);
    const capMinor = euroField(cap);
    if (!unitMinor || unitMinor === "0" || !capMinor || capMinor === "0") throw new Error("Укажите порог за единицу и годовой лимит в евро.");
    if (!/^\d{1,4}$/u.test(priority.trim())) throw new Error("Приоритет — целое число: больше — главнее.");
    if (!basis.trim()) throw new Error("Укажите основание приоритета: «lex specialis: …», норма.");
    if (!source.trim()) throw new Error("Укажите источник: норма, письмо gestoría.");
    const common = { unitLimitMinor: unitMinor, annualCapMinor: capMinor, source: source.trim(), setBy: "owner" as const,
      priority: Number(priority.trim()), priorityBasis: basis.trim(), sphere: { groups: groups.length ? [...groups] : null, condition } };
    if (scope === "period") {
      const first = year(fromYear);
      if (!first) throw new Error("Укажите налоговый период — год, например 2027.");
      const last = untilYear.trim() ? year(untilYear) : null;
      if (untilYear.trim() && !last) throw new Error("«По период» — год, например 2027.");
      const appliedYear = applied.trim() ? year(applied) : null;
      if (applied.trim() && !appliedYear) throw new Error("«Применить с периода» — год.");
      return { ...common, scope, from: `${first}-01-01`, until: last ? `${last}-12-31` : null, appliedFrom: appliedYear ? `${appliedYear}-01-01` : null };
    }
    if (!from) throw new Error("Укажите дату, с которой действует версия.");
    const appliedDay = applied.trim() ? applied.trim().split(".").reverse().join("-") : null;
    if (appliedDay && !/^\d{4}-\d{2}-\d{2}$/u.test(appliedDay)) throw new Error("«Применить с даты» — дд.мм.гггг.");
    return { ...common, scope, from, until: until ?? null, appliedFrom: appliedDay };
  }
  return <form className="ledger-irpf-form" aria-label={label} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (!preview || previewOnly) {
        setPreview(await previewRule(rule()));
        return;
      }
      await saveRule(rule());
      done();
    });
  }}>
    <FieldGrid>
      <Field label="Как действует" wide hint="Норма «a partir de la entrada en vigor» — с даты; «para los períodos impositivos…» — с налогового периода">
        {control => <select {...control} value={scope} onChange={event => { setScope(event.target.value as "date" | "period"); changed(); }}>
          <option value="date">С даты (по дате ввода средства)</option><option value="period">С налогового периода (год IRPF)</option>
        </select>}</Field>
      {scope === "date" ? <>
        <Field label="Действует с">{control => <DateField {...control} defaultValue={start?.from ?? undefined}
          onChange={value => { setFrom(value); changed(); }} />}</Field>
        <Field label="По (необязательно)" hint="Временная мера: после неё снова действует прежнее">{control =>
          <DateField {...control} defaultValue={start?.until ?? undefined} onChange={value => { setUntil(value); changed(); }} />}</Field>
        <Field label="Применить с даты" hint="дд.мм.гггг, если версия начинается в закрытом периоде">{control => <input {...control} value={applied}
          onChange={event => { setApplied(event.target.value); changed(); }} />}</Field>
      </> : <>
        <Field label="С налогового периода" hint="Год, например 2027">{control => <input {...control} value={fromYear} inputMode="numeric"
          onChange={event => { setFromYear(event.target.value); changed(); }} />}</Field>
        <Field label="По период (необязательно)" hint="Включительно; для меры на один год — тот же год">{control => <input {...control} value={untilYear}
          inputMode="numeric" onChange={event => { setUntilYear(event.target.value); changed(); }} />}</Field>
        <Field label="Применить с периода" hint="Год, если начало в закрытом периоде">{control => <input {...control} value={applied} inputMode="numeric"
          onChange={event => { setApplied(event.target.value); changed(); }} />}</Field>
      </>}
      <Field label="Порог за единицу, €" hint="Без вычитаемого IVA">{control => <input {...control} value={unit} inputMode="decimal"
        onChange={event => { setUnit(event.target.value); changed(); }} />}</Field>
      <Field label="Лимит в год, €">{control => <input {...control} value={cap} inputMode="decimal"
        onChange={event => { setCap(event.target.value); changed(); }} />}</Field>
      <Field label="Приоритет" hint="Больше — главнее; у закона 0">{control => <input {...control} value={priority} inputMode="numeric"
        onChange={event => { setPriority(event.target.value); changed(); }} />}</Field>
      <Field label="Основание приоритета" hint="«lex specialis: …», ссылка на норму">{control => <input {...control} value={basis} maxLength={500}
        onChange={event => { setBasis(event.target.value); changed(); }} />}</Field>
      <fieldset className="ledger-irpf-groups ledger-irpf-wide">
        <legend>Группы средств — ни одной: все группы</legend>
        {(Object.keys(assetGroups) as AssetGroup[]).map(id => <label key={id} className="ledger-irpf-check-row">
          <input type="checkbox" checked={groups.includes(id)} onChange={event => {
            setGroups(current => event.target.checked ? [...current, id] : current.filter(item => item !== id));
            changed();
          }} />Группа {assetGroups[id].number}</label>)}
      </fieldset>
      <Field label="Состояние средств">{control => <select {...control} value={condition}
        onChange={event => { setCondition(event.target.value as "new" | "used" | "any"); changed(); }}>
        <option value="new">Новые</option><option value="used">Б/у</option><option value="any">Новые и б/у</option>
      </select>}</Field>
      <Field label="Источник" wide>{control => <input {...control} value={source} maxLength={500}
        onChange={event => { setSource(event.target.value); changed(); }} />}</Field>
    </FieldGrid>
    {preview && <Notice tone={preview.ok ? "info" : "warning"} label="Что изменит версия">{preview.text}</Notice>}
    <div className="ledger-irpf-actions">
      {previewOnly ? <Button type="submit" disabled={action.busy}>Показать эффект</Button>
        : <Button rank={preview?.ok ? "primary" : "secondary"} type="submit" disabled={action.busy || (preview !== undefined && !preview.ok)}>
          {preview?.ok ? "Добавить версию" : "Показать эффект"}</Button>}
    </div>
    {action.feedback}
  </form>;
}
