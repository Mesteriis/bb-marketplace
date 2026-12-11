import { useState } from "react";
import type { IrpfYearDecisions } from "../../core/irpf/settings.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps, ResidenceRow } from "./index.tsx";
import { settingsDraft, settingsOf } from "./model.ts";

type Status = "resident" | "nonresident";
const statusText: Record<Status, string> = { resident: "резидент", nonresident: "нерезидент" };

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
          {residence.value.map(row => <li key={row.year}>{row.year}: Испания — {statusText[row.es.status]}, Россия — {statusText[row.ru.status]}
            {row.ru.daysInRussia === null ? "" : ` (${row.ru.daysInRussia} дн.)`}{row.stored ? "" : " (по умолчанию)"} ·
            {" "}{row.review === "confirmed" ? "подтверждено" : "ждёт бухгалтера и юристов"}{row.includeForeign ? " · включён учёт дохода из России — противоречит решению от 06.12.2026" : ""}</li>)}
        </ul>
      </>}
    </section>
    <section className="ledger-irpf-block" aria-label="Решения года">
      <h2>Решения {year} года</h2>
      {settings.status === "loading" && <p role="status">Загрузка решений…</p>}
      {settings.status === "error" && <Notice tone="error">{settings.message}</Notice>}
      {/* Keyed by the closed state too: a year opened again shows its form open, not the closed state it was read with. */}
      {settings.status === "ready" && <SettingsForm key={`${year}:${settings.value.closed ? "closed" : "open"}`} settings={settings.value} save={props.saveSettings} />}
      {settings.status === "ready" && settings.value.closed && props.previewReopen && props.reopenYear
        && <ReopenYear key={`reopen-${year}`} year={year} preview={props.previewReopen} reopen={props.reopenYear} />}
    </section>
  </div>;
}

/** A closed year changes only here: the preview says what model 100 becomes, the owner confirms it. */
function ReopenYear({ year, preview, reopen }: { year: number; preview: NonNullable<IrpfScreenProps["previewReopen"]>;
  reopen: NonNullable<IrpfScreenProps["reopenYear"]> }) {
  const action = useAction();
  const [shown, setShown] = useState<{ text: string; token: string } | null>(null);
  return <div className="ledger-irpf-block" aria-label={`Открыть ${year} год заново`}>
    <p className="ledger-irpf-muted">Год {year} закрыт: оценка модели 100, анкета семьи, вариант подачи и резидентство года зафиксированы при
      закрытии. Исправить их можно, только открыв год заново.</p>
    {shown && <Notice tone="warning">{shown.text}</Notice>}
    <div className="ledger-irpf-actions">
      {!shown ? <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
        setShown(await preview(year));
        return "";
      })}>Открыть год заново…</Button>
        : <>
          <Button rank="primary" disabled={action.busy} onClick={() => void action.run(async () => {
            await reopen(year, shown.token);
            setShown(null);
            return `Год ${year} открыт.`;
          })}>Открыть {year} год</Button>
          <Button rank="quiet" disabled={action.busy} onClick={() => setShown(null)}>Отмена</Button>
        </>}
    </div>
    {action.feedback}
  </div>;
}

function ResidenceForm({ year, row, save }: { year: number; row: ResidenceRow | null; save: IrpfScreenProps["saveResidence"] }) {
  const action = useAction();
  const [es, setEs] = useState<Status>(row?.es.status ?? "resident");
  const [ru, setRu] = useState<Status>(row?.ru.status ?? "nonresident");
  const [days, setDays] = useState(row?.ru.daysInRussia === null || row?.ru.daysInRussia === undefined ? "" : String(row.ru.daysInRussia));
  const [source, setSource] = useState(row?.stored ? row.source : "");
  const [confirmed, setConfirmed] = useState(row?.review === "confirmed");
  return <form className="ledger-irpf-form" aria-label={`Резидентство ${year}`} onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      if (days.trim() && !/^\d{1,3}$/u.test(days.trim())) throw new Error("Дни в России — целое число от 0 до 366.");
      await save({ year, es: { status: es }, ru: { status: ru, daysInRussia: days.trim() ? Number(days.trim()) : null },
        source: source.trim() || "Решение владельца", review: confirmed ? "confirmed" : "needs_review", includeForeign: row?.includeForeign ?? false, foreignCredit: row?.foreignCredit ?? null });
      return "Сохранено.";
    });
  }}>
    {row && !row.stored && <p className="ledger-irpf-muted">{row.source}</p>}
    <FieldGrid>
      <Field label={`Испания, ${year}`}>{control => <select {...control} value={es} onChange={event => setEs(event.target.value as Status)}>
        <option value="resident">Резидент</option><option value="nonresident">Нерезидент</option>
      </select>}</Field>
      <Field label={`Россия, ${year}`}>{control => <select {...control} value={ru} onChange={event => setRu(event.target.value as Status)}>
        <option value="resident">Резидент</option><option value="nonresident">Нерезидент</option>
      </select>}</Field>
      <Field label="Дней в России" hint="Необязательно; 183 и больше — резидент (ст. 207 НК РФ)">{control => <input {...control} value={days}
        inputMode="numeric" onChange={event => setDays(event.target.value)} />}</Field>
      <Field label="Источник" hint="Документ или чьё решение">{control => <input {...control} value={source} maxLength={500}
        onChange={event => setSource(event.target.value)} />}</Field>
    </FieldGrid>
    <label className="ledger-irpf-check-row"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      Подтверждено бухгалтером и юристами</label>
    <div className="ledger-irpf-actions"><Button rank="primary" type="submit" disabled={action.busy}>Сохранить резидентство</Button></div>
    {action.feedback}
  </form>;
}

function SettingsForm({ settings, save }: { settings: IrpfYearDecisions & { stored: boolean };
  save(value: IrpfYearDecisions): Promise<readonly string[]> }) {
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
          <option value="">Нет данных — ждёт бухгалтера</option><option value="19">19 %</option><option value="20">20 %</option>
        </select>}</Field> : <p className="ledger-irpf-muted ledger-irpf-wide">Ставка аванса 130 в {settings.year} году — 20 %.</p>}
      <Field label="Критерий признания доходов" wide hint={`Начисление (devengo, ст. 14.1.b LIRPF) — доход по дате счёта: счёт декабря,
        оплаченный в январе, — доход декабря. Кассовый (cobros y pagos, ст. 7.2 RIRPF) — по дате оплаты; выбирается в декларации, для
        доходов и расходов, не меньше чем на три года. Пока не задано, Ledger считает доход по дате оплаты — ждёт бухгалтера.`}>
        {control => <select {...control} value={draft.criterion} onChange={set("criterion")}>
          <option value="">Не задано — ждёт бухгалтера</option><option value="accrual">Начисление (devengo)</option>
          <option value="cash">Кассовый (cobros y pagos)</option>
        </select>}</Field>
      <Field label="Удержания IRPF за год, €" hint="Retenciones клиентов; обычно 0">{control => <input {...control} value={draft.withholding}
        inputMode="decimal" onChange={set("withholding")} />}</Field>
      {(["I", "II", "III", "IV"] as const).map((name, index) => <Field key={name} label={`Удержания ${name} квартала, €`}
        hint={index === 0 ? "Графа 06 модели 130: удержания IRPF клиентов за квартал; пусто — не внесено (0)" : undefined}>
        {control => <input {...control} value={draft.quarters[index]} inputMode="decimal" onChange={event => {
          const value = event.target.value;
          setDraft(current => ({ ...current, quarters: current.quarters.map((item, at) => at === index ? value : item) as typeof current.quarters }));
        }} />}</Field>)}
      <Field label={`Доход деятельности ${settings.year - 1} года`} wide hint={`Графа 13 модели 130 (ст. 110.3.c RIRPF): при чистом доходе
        ${settings.year - 1} года до 12 000 € аванс уменьшается на 25–100 € в квартал; без деятельности доход считается 0. Пока не внесено,
        уменьшение не применяется — ждёт бухгалтера.`}>
        {control => <select {...control} value={draft.previous} onChange={set("previous")}>
          <option value="">Не внесён — ждёт бухгалтера</option><option value="none">Деятельности не было (0 €)</option>
          <option value="amount">Сумма из декларации</option>
        </select>}</Field>
      {draft.previous === "amount" ? <Field label={`Чистый доход ${settings.year - 1}, €`} hint="Rendimiento neto de la actividad, из декларации 100">
        {control => <input {...control} value={draft.previousAmount} inputMode="decimal" onChange={set("previousAmount")} />}</Field> : null}
      <Field label={`Доход ${settings.year - 1} с удержанием IRPF, %`} hint={`Ст. 109.1 RIRPF: от 70 % аванс 130 не обязателен. Нужна, только если
        в Ledger нет выданных счетов ${settings.year - 1} — иначе доля берётся из книги; пусто — не внесена (0 %)`}>
        {control => <input {...control} value={draft.share} inputMode="decimal" onChange={set("share")} />}</Field>
      <Field label="Минимум по детям (ст. 58)" wide hint="Дети из анкеты семьи до 25 лет на 31.12, живут с вами, доход ребёнка до 8 000 €, своя
        декларация не больше 1 800 €. Первый — 2 400 €, второй — 2 700 €, до трёх лет ещё 2 800 €; при индивидуальной подаче — пополам с
        супругом. Пока не задано, минимум не применяется — ждёт бухгалтера.">
        {control => <select {...control} value={draft.children} onChange={set("children")}>
          <option value="">Не задано — ждёт бухгалтера</option><option value="yes">Условия выполнены</option><option value="no">Не применять</option>
        </select>}</Field>
      <Field label="Уменьшение 20 % при начале деятельности (ст. 32.3)" wide hint="Первый год с положительным доходом и следующий; в прошлом году
        деятельности не было; не больше половины выручки от прежнего работодателя; 20 % не больше чем от 100 000 €. Пока не задано, не
        применяется — ждёт бухгалтера.">
        {control => <select {...control} value={draft.start} onChange={set("start")}>
          <option value="">Не задано — ждёт бухгалтера</option><option value="yes">Условия выполнены — применять</option><option value="no">Не применять</option>
        </select>}</Field>
      <Field label="Оплата модели 100 (ст. 62.2 RIRPF)" wide hint={`Целиком до 30.06.${settings.year + 1} или без процентов: 60 % до 30.06 и 40 % до
        05.11 — только при подаче в срок. Пока не задано, бюджет делит 60/40 — ждёт решения при подаче.`}>
        {control => <select {...control} value={draft.payment} onChange={set("payment")}>
          <option value="">Не задано — бюджет делит 60/40</option><option value="whole">Целиком</option><option value="split">60 % и 40 %</option>
        </select>}</Field>
      <Field label="Доход из России за год, €" hint="Если листков нет; в итог входит, только когда включено «Учитывать в расчётах»">{control =>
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
