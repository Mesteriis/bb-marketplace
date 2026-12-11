// «Индивидуальная / общая»: both variants of model 100 side by side with the difference, the year's choice, and the
// family questionnaire (married since, the spouse's residence and income, children). Every figure waits for the accountant.
import { useState } from "react";
import type { AnnualView } from "../../core/irpf/contract.ts";
import type { FamilyStatus } from "../../core/irpf/family.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { Data } from "./index.tsx";
import { differenceText, euroField } from "./model.ts";

export interface FilingActions {
  family: Data<{ family: FamilyStatus | null; stored: boolean }>;
  saveFamily(value: FamilyStatus): Promise<void>;
  saveFiling(year: number, filing: "individual" | "joint"): Promise<void>;
}

const sum = (minor: string | null) => minor === null ? "не считается" : amount(minor, "EUR");

export function FilingBlock({ view, actions }: { view: AnnualView; actions: FilingActions }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { filing } = view;
  const choose = async (value: "individual" | "joint") => {
    setBusy(true);
    setError("");
    try {
      await actions.saveFiling(view.year, value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return <section className="ledger-irpf-block" aria-label="Индивидуальная / общая">
    <h2>Индивидуальная / общая · оценка, ждёт бухгалтера</h2>
    {!filing.available && <Notice tone="info">{filing.reason}</Notice>}
    {filing.available && <>
      <div className="ledger-irpf-actions" role="group" aria-label={`Вариант подачи ${view.year}`}>
        {(["individual", "joint"] as const).map(kind => <Button key={kind} rank={filing.selected === kind ? "secondary" : "quiet"} aria-pressed={filing.selected === kind}
          disabled={busy} onClick={() => (filing.selected !== kind || !filing.chosen) && void choose(kind)}>{kind === "joint" ? "Общая (tributación conjunta)" : "Индивидуальная"}</Button>)}
      </div>
      <p className="ledger-irpf-muted" data-filing-default={!filing.chosen || undefined}>{filing.chosen
        ? `Вариант «${filing.selected === "joint" ? "общая" : "индивидуальная"}» выбран владельцем.`
        : `Вариант «${filing.selected === "joint" ? "общая" : "индивидуальная"}» — по умолчанию, владелец его не подтверждал: нажмите нужный.`}</p>
      <div className="ledger-filing-table"><DataTable label={`Варианты подачи ${view.year}`} columns={[{ key: "line", label: "" }, { key: "individual", label: "Индивидуальная", align: "end" },
        { key: "joint", label: "Общая", align: "end" }]} groups={[{ id: "variants", rows: [
        { id: "base", cells: { line: "Base liquidable general", individual: sum(filing.individual.baseMinor), joint: sum(filing.joint?.baseMinor ?? null) } },
        { id: "reduction", cells: { line: "Уменьшение по ст. 84.2.3.º", individual: "—", joint: sum(filing.joint?.reductionMinor ?? null) } },
        { id: "minimum", cells: { line: "Mínimo personal", individual: sum(filing.individual.minimumMinor), joint: sum(filing.joint?.minimumMinor ?? null) } },
        { id: "cuota", cells: { line: "Cuota", individual: sum(filing.individual.cuotaMinor), joint: sum(filing.joint?.cuotaMinor ?? null) } },
        { id: "result", cells: { line: "Итог", individual: sum(filing.individual.resultMinor), joint: sum(filing.joint?.resultMinor ?? null) } },
      ] }]} /></div>
      {differenceText(filing.differenceMinor) && <p className="ledger-irpf-muted">{differenceText(filing.differenceMinor)} Основной итог — вариант
        «{filing.selected === "joint" ? "общая" : "индивидуальная"}»; он же в налоговых сроках бюджета и прогноза.</p>}
      <p className="ledger-irpf-muted">Ст. 84.2.3.º LIRPF: 3 400 € — сначала из общей базы, без отрицательной, остаток — из базы сбережений;
        личный минимум один на семью (ст. 84.2.2.º). Общая подача недоступна в годы режима ст. 93.</p>
    </>}
    {error && <Notice tone="error">{error}</Notice>}
    <FamilyForm actions={actions} />
  </section>;
}

function FamilyForm({ actions }: { actions: FilingActions }) {
  const stored = actions.family.status === "ready" ? actions.family.value.family : null;
  const [marriedOn, setMarriedOn] = useState<string | undefined>(stored?.marriedOn ?? undefined);
  const [resident, setResident] = useState(stored?.spouseResident ?? true);
  const [income, setIncome] = useState(stored ? (BigInt(stored.spouseIncomeMinor) / 100n).toString() : "0");
  const [children, setChildren] = useState(stored?.children.map(row => String(row.birthYear)).join(", ") ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  if (actions.family.status === "loading") return <p role="status" className="ledger-irpf-muted">Загрузка анкеты семьи…</p>;
  if (actions.family.status === "error") return <Notice tone="error">{actions.family.message}</Notice>;
  const incomeMinor = euroField(income);
  const years = children.split(/[\s,;]+/u).filter(Boolean);
  const childYears = years.map(Number);
  const childrenOk = childYears.every(year => Number.isInteger(year) && year >= 1950 && year <= 2100);
  return <Disclosure label={actions.family.value.stored ? "Анкета семьи" : "Анкета семьи · не заполнена"}>
    <FieldGrid>
      <Field label="В браке с" hint="Пусто — не в браке.">{control => <DateField {...control} defaultValue={marriedOn} onChange={setMarriedOn} />}</Field>
      <Field label="Супруг(а) — налоговый резидент Испании">{control => <select {...control} value={resident ? "yes" : "no"}
        onChange={event => setResident(event.currentTarget.value === "yes")}><option value="yes">Да</option><option value="no">Нет</option></select>}</Field>
      <Field label="Доход супруги за год, €" error={incomeMinor === null ? "Сумма, например 0." : undefined}>
        {control => <input {...control} inputMode="decimal" value={income} onChange={event => setIncome(event.currentTarget.value)} />}</Field>
      <Field label="Дети — годы рождения" hint="Через запятую; пусто — детей нет." error={!childrenOk ? "Годы, например 2027, 2029." : undefined}>
        {control => <input {...control} value={children} onChange={event => setChildren(event.currentTarget.value)} />}</Field>
    </FieldGrid>
    <div className="ledger-irpf-actions">
      <Button rank="secondary" disabled={busy || incomeMinor === null || !childrenOk} onClick={async () => {
        setBusy(true);
        setMessage("");
        try {
          await actions.saveFamily({ marriedOn: marriedOn ?? null, spouseResident: resident, spouseIncomeMinor: incomeMinor!,
            children: childYears.map(birthYear => ({ birthYear })) });
          setMessage("Анкета сохранена.");
        } catch (reason) {
          setMessage(reason instanceof Error ? reason.message : String(reason));
        } finally {
          setBusy(false);
        }
      }}>Сохранить анкету</Button>
      {message && <span role="status" className="ledger-irpf-muted">{message}</span>}
    </div>
  </Disclosure>;
}
