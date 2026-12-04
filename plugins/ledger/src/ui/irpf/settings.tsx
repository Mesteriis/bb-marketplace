import { useState } from "react";
import type { IrpfYearSettings } from "../../core/irpf/settings.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps, ResidenceRow } from "./index.tsx";
import { settingsDraft, settingsOf } from "./model.ts";

/** «Решения года»: tax residence of the year with «Учитывать доход из России», the advance rate and the figures. */
export function SettingsBlock(props: IrpfScreenProps) {
  const { residence, settings, year } = props;
  return <div className="ledger-irpf-block">
    <section className="ledger-irpf-block" aria-label="Налоговое резидентство">
      <h2>Налоговое резидентство</h2>
      {residence.status === "loading" && <p role="status">Загрузка резидентства…</p>}
      {residence.status === "error" && <Notice tone="error">{residence.message}</Notice>}
      {residence.status === "ready" && <>
        <ResidenceForm key={year} year={year} row={residence.value.find(row => row.year === year) ?? null} save={props.saveResidence} />
        <ul className="ledger-irpf-list ledger-irpf-muted" aria-label="Резидентство по годам">
          {residence.value.map(row => <li key={row.year}>{row.year}: {row.country === "ES" ? "Испания" : "Россия"}
            {row.stored ? "" : " (по умолчанию)"} · {row.review === "confirmed" ? "подтверждено" : "ждёт PBA и юристов"}
            {row.includeForeign ? " · доход из России учитывается" : ""}</li>)}
        </ul>
      </>}
    </section>
    <section className="ledger-irpf-block" aria-label="Решения года">
      <h2>Решения {year} года</h2>
      {settings.status === "loading" && <p role="status">Загрузка решений…</p>}
      {settings.status === "error" && <Notice tone="error">{settings.message}</Notice>}
      {settings.status === "ready" && <SettingsForm key={year} settings={settings.value} save={props.saveSettings} />}
    </section>
  </div>;
}

function ResidenceForm({ year, row, save }: { year: number; row: ResidenceRow | null; save: IrpfScreenProps["saveResidence"] }) {
  const action = useAction();
  const [country, setCountry] = useState<"ES" | "RU">(row?.country ?? "ES");
  const [source, setSource] = useState(row?.stored ? row.source : "");
  const [foreign, setForeign] = useState(row?.includeForeign ?? false);
  const [confirmed, setConfirmed] = useState(row?.review === "confirmed");
  return <form className="ledger-irpf-form" aria-label={`Резидентство ${year}`} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      await save({ year, country, source: source.trim() || "Решение владельца", review: confirmed ? "confirmed" : "needs_review",
        includeForeign: foreign });
      return "Сохранено.";
    });
  }}>
    {row && !row.stored && <p className="ledger-irpf-muted">{row.source}</p>}
    <FieldGrid>
      <Field label={`Резидент в ${year}`}>{control => <select {...control} value={country}
        onChange={event => setCountry(event.target.value as "ES" | "RU")}>
        <option value="ES">Испания</option><option value="RU">Россия</option>
      </select>}</Field>
      <Field label="Источник" hint="Документ или чьё решение">{control => <input {...control} value={source} maxLength={500}
        onChange={event => setSource(event.target.value)} />}</Field>
    </FieldGrid>
    <label className="ledger-irpf-check-row"><input type="checkbox" checked={foreign} onChange={event => setForeign(event.target.checked)} />
      Учитывать доход из России {year} (справочно в модели 100)</label>
    <label className="ledger-irpf-check-row"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      Подтверждено PBA и юристами</label>
    <div className="ledger-irpf-actions"><Button rank="primary" type="submit" disabled={action.busy}>Сохранить резидентство</Button></div>
    {action.feedback}
  </form>;
}

function SettingsForm({ settings, save }: { settings: IrpfYearSettings & { stored: boolean };
  save(value: IrpfYearSettings): Promise<readonly string[]> }) {
  const action = useAction();
  const [draft, setDraft] = useState(() => settingsDraft(settings));
  const [closed, setClosed] = useState(settings.closed ?? false);
  const set = (key: keyof typeof draft) => (event: { target: { value: string } }) => setDraft(current => ({ ...current, [key]: event.target.value }));
  return <form className="ledger-irpf-form" aria-label={`Решения ${settings.year} года`} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      const value = settingsOf(settings.year, draft, settings.review, closed);
      if (typeof value === "string") throw new Error(value);
      const warnings = await save(value);
      return warnings.length ? `Сохранено. Внимание — ${warnings.join(" ")}` : "Сохранено.";
    });
  }}>
    <FieldGrid>
      {settings.year >= 2027 ? <Field label="Ставка аванса 130" wide hint={`Ставка ${settings.year} года — 19 или 20 %: зависит от оборота за
        ${settings.year - 2} год (ст. 101.11 LIRPF). Ledger этот оборот не знает: укажите ставку, когда её подтвердит gestoría. Пока не
        указана, налоговая цель пишет «нет данных».`}>
        {control => <select {...control} value={draft.rate} onChange={set("rate")}>
          <option value="">Нет данных — ждёт PBA</option><option value="19">19 %</option><option value="20">20 %</option>
        </select>}</Field> : <p className="ledger-irpf-muted ledger-irpf-wide">Ставка аванса 130 в {settings.year} году — 20 %.</p>}
      <Field label="Удержания IRPF за год, €" hint="Retenciones клиентов; обычно 0">{control => <input {...control} value={draft.withholding}
        inputMode="decimal" onChange={set("withholding")} />}</Field>
      <Field label="Доход из России за год, €" hint="Справочно; входит, только если включено в резидентстве">{control =>
        <input {...control} value={draft.income} inputMode="decimal" onChange={set("income")} />}</Field>
      <Field label="Налог, уплаченный в России, €">{control => <input {...control} value={draft.tax} inputMode="decimal" onChange={set("tax")} />}</Field>
      <Field label="Источник сумм России" hint="Справка, листки, курс">{control => <input {...control} value={draft.source} maxLength={500}
        onChange={set("source")} />}</Field>
    </FieldGrid>
    <label className="ledger-irpf-check-row"><input type="checkbox" checked={closed} onChange={event => setClosed(event.target.checked)} />
      Год {settings.year} закрыт: декларация подана, вычеты года не меняются</label>
    <div className="ledger-irpf-actions"><Button rank="primary" type="submit" disabled={action.busy}>Сохранить решения</Button></div>
    {action.feedback}
  </form>;
}
