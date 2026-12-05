import { useState } from "react";
import type { RadarSettings } from "../../core/radar/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { statusLabels } from "../../core/radar/status.ts";
import type { RadarScreenProps, RunsData } from "./index.tsx";
import { momentText, runLine, unbroken, weekdayLabels } from "./model.ts";

const proposalText = { proposed: "ждёт проверки", verified: "подтверждено", rejected_by_verifier: "отклонено проверяющим", unverified: "не проверено" };

/** «Запуски и источники»: run now, the journal of runs, the settings, the allowed sources and the rules watched. */
export function RunsBlock({ data, runNow, saveSettings, openThread, mainThread }: { data: RunsData }
  & Pick<RadarScreenProps, "runNow" | "saveSettings" | "openThread" | "mainThread">) {
  const action = useAction();
  const open = (threadId: string) => void action.run(() => openThread(threadId));
  return <div className="ledger-radar-block">
    <section className="ledger-radar-block" aria-label="Запуски">
      <h2>Запуски</h2>
      <p className="ledger-radar-muted">Исследователь ищет изменения по реестру правил на разрешённых источниках, независимый проверяющий
        открывает первоисточники; вам показываются только подтверждённые находки. Каждый прогон — субтреды основного чата радара, где всегда
        одна свежая сводка. По расписанию —
        {" "}{weekdayLabels[data.settings.weekday - 1]}, {String(data.settings.hour).padStart(2, "0")}:00 (Мадрид).</p>
      <div className="ledger-radar-actions">
        <Button rank="primary" disabled={action.busy || data.active || !data.settings.projectId}
          onClick={() => void action.run(async () => { await runNow(); return "Прогон запущен."; })}>Запустить сейчас</Button>
        {data.settings.mainThreadId
          ? <Button disabled={action.busy} onClick={() => open(data.settings.mainThreadId!)}>Основной чат</Button>
          : <Button disabled={action.busy || !data.settings.projectId}
            onClick={() => void action.run(async () => { await mainThread(); return "Основной чат создан."; })}>Создать основной чат</Button>}
        {data.active && <span className="ledger-radar-muted">Прогон идёт.</span>}
        {!data.settings.projectId && <span className="ledger-radar-muted">Укажите проект BB в настройках.</span>}
      </div>
      {action.feedback}
      {data.runs.length ? <div className="ledger-radar-runs">{data.runs.map(run => <Disclosure key={run.id} label={runLine(run)}>
        <dl className="ledger-radar-lines">
          <div><dt>Вид</dt><dd>{run.kind === "opportunity" ? "возможности" : "изменения законов"}</dd></div>
          {([["Исследователь", run.researcher], ["Проверяющий", run.verifier]] as const).map(([who, request]) => request && <div key={who}>
            <dt>{who}</dt><dd className="ledger-radar-actions">{request.model}{request.threadId && <Button disabled={action.busy}
              aria-label={`Субтред: ${who.toLowerCase()}, ${runLine(run)}`} onClick={() => open(request.threadId!)}>Открыть субтред</Button>}</dd></div>)}
          <div><dt>Дубли и чужие источники</dt><dd>дублей {run.counts.duplicates}, отброшено источников {run.counts.droppedSources}</dd></div>
          <div><dt>Срочные уведомления</dt><dd>{run.counts.pushed}</dd></div>
          {run.finishedAt && <div><dt>Завершён</dt><dd>{momentText(run.finishedAt)}</dd></div>}
        </dl>
        {run.proposals.length > 0 && <ul className="ledger-radar-list" aria-label="Предложения прогона">
          {run.proposals.map(row => <li key={row.id}>{row.title} — {row.legal ? `${statusLabels[row.legal]}, ` : ""}{proposalText[row.state]}
            {row.reason ? `: ${row.reason}` : ""}</li>)}
        </ul>}
        {run.rejections.length > 0 && <ul className="ledger-radar-list" aria-label="Отклонено инструментом">
          {run.rejections.map((row, index) => <li key={index}>{row.title} — {row.reason}</li>)}
        </ul>}
        {([["исследователя", run.researcher], ["проверяющего", run.verifier]] as const).map(([who, request]) => request && request.refusals.total > 0
          && <ul key={who} className="ledger-radar-list" aria-label={`Отказы аргументов ${who}`}>
            <li>Отказы аргументов {who}: {request.refusals.total}{request.refusals.total > request.refusals.reasons.length
              ? `, показаны первые ${request.refusals.reasons.length}` : ""}</li>
            {request.refusals.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
          </ul>)}
        {run.notes.map((line, index) => <p key={index} className="ledger-radar-muted">{line}</p>)}
      </Disclosure>)}</div> : <EmptyState>Прогонов ещё не было.</EmptyState>}
    </section>
    <SettingsForm settings={data.settings} projects={data.projects} save={saveSettings} />
    <section className="ledger-radar-block" aria-label="Разрешённые источники">
      <h2>Разрешённые источники</h2>
      <p className="ledger-radar-muted">Находка без ссылки на один из этих доменов отклоняется; ссылки на другие домены отбрасываются.</p>
      <p>{data.domains.join(", ")}</p>
    </section>
    <section className="ledger-radar-block" aria-label="Реестр правил">
      <h2>Реестр правил</h2>
      <DataTable label="Правила, которые сторожит радар" columns={[
        { key: "quantity", label: "Правило" }, { key: "value", label: "Значение в Ledger" }, { key: "path", label: "Как меняется" },
        { key: "reviewed", label: "Сверка" },
      ]} groups={[{ id: "catalog", rows: data.catalog.map(row => ({ id: row.id, cells: {
        quantity: <span className="ledger-radar-cell"><span>{row.quantity}</span><span className="ledger-radar-muted">{row.module}</span></span>,
        value: unbroken(row.value), path: row.path === "versioned" ? "версия данных" : "правка расчёта",
        reviewed: row.reviewedOn ? formatDay(row.reviewedOn) : "—",
      } })) }]} />
    </section>
  </div>;
}

function SettingsForm({ settings, projects, save }: { settings: RadarSettings; projects: readonly { id: string; name: string }[];
  save(settings: RadarSettings): Promise<{ updated: number; failed: number } | null> }) {
  const action = useAction();
  const [draft, setDraft] = useState(() => ({ ...settings, projectId: settings.projectId ?? "", weekday: String(settings.weekday),
    hour: String(settings.hour), urgentDays: String(settings.urgentDays), requestTtlMinutes: String(settings.requestTtlMinutes),
    domains: settings.domains.join(", "), opportunityWeekday: String(settings.opportunityWeekday), opportunityHour: String(settings.opportunityHour),
    opportunityUrgentDays: String(settings.opportunityUrgentDays), opportunityOpeningDays: String(settings.opportunityOpeningDays),
    archiveAfterDays: settings.archiveAfterDays === null ? "" : String(settings.archiveAfterDays), announceRuns: settings.announceRuns,
    showThreads: settings.showThreads }));
  const known = projects.some(row => row.id === draft.projectId) || !draft.projectId;
  const set = (key: keyof typeof draft) => (value: string | boolean) => setDraft(current => ({ ...current, [key]: value }));
  const number = (text: string, label: string, min: number, max: number) => {
    if (!/^\d{1,3}$/u.test(text.trim()) || Number(text) < min || Number(text) > max) throw new Error(`${label}: целое от ${min} до ${max}.`);
    return Number(text);
  };
  return <form className="ledger-radar-block" aria-label="Настройки радара" onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      const visibility = await save({ projectId: draft.projectId.trim() || null, providerId: draft.providerId.trim(), researcherModel: draft.researcherModel.trim(),
        verifierModel: draft.verifierModel.trim(), weekday: number(draft.weekday, "День", 1, 7), hour: number(draft.hour, "Час", 0, 23),
        urgentDays: number(draft.urgentDays, "Порог срочности", 0, 90), requestTtlMinutes: number(draft.requestTtlMinutes, "Срок запроса", 10, 720),
        domains: draft.domains.split(/[\s,]+/u).map(item => item.trim().toLowerCase()).filter(Boolean),
        opportunityWeekday: number(draft.opportunityWeekday, "День поиска возможностей", 1, 7),
        opportunityHour: number(draft.opportunityHour, "Час поиска возможностей", 0, 23),
        opportunityUrgentDays: number(draft.opportunityUrgentDays, "Срочно до конца окна", 0, 90),
        opportunityOpeningDays: number(draft.opportunityOpeningDays, "Срочно до начала окна", 0, 30),
        mainThreadId: settings.mainThreadId, announceRuns: draft.announceRuns, showThreads: draft.showThreads,
        archiveAfterDays: draft.archiveAfterDays.trim() ? number(draft.archiveAfterDays, "Архив субтредов через", 1, 365) : null });
      return visibility ? `Сохранено. Треды радара ${draft.showThreads ? "показаны" : "скрыты"}: ${visibility.updated}${
        visibility.failed ? `, BB не изменил: ${visibility.failed}` : ""}.` : "Сохранено.";
    });
  }}>
    <h2>Настройки</h2>
    <FieldGrid>
      <Field label="Проект BB для тредов" hint="В этом проекте откроются треды агентов; без него радар не запускается">{control =>
        projects.length && known ? <select {...control} value={draft.projectId} onChange={event => set("projectId")(event.target.value)}>
          <option value="">не выбран</option>
          {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select> : <input {...control} value={draft.projectId} onChange={event => set("projectId")(event.target.value)} />}</Field>
      <Field label="Провайдер">{control => <input {...control} value={draft.providerId} onChange={event => set("providerId")(event.target.value)} />}</Field>
      <Field label="Модель исследователя">{control => <input {...control} value={draft.researcherModel}
        onChange={event => set("researcherModel")(event.target.value)} />}</Field>
      <Field label="Модель проверяющего">{control => <input {...control} value={draft.verifierModel}
        onChange={event => set("verifierModel")(event.target.value)} />}</Field>
      <Field label="День запуска">{control => <select {...control} value={draft.weekday} onChange={event => set("weekday")(event.target.value)}>
        {weekdayLabels.map((label, index) => <option key={label} value={String(index + 1)}>{label}</option>)}</select>}</Field>
      <Field label="Час запуска (Мадрид)">{control => <input {...control} value={draft.hour} inputMode="numeric"
        onChange={event => set("hour")(event.target.value)} />}</Field>
      <Field label="Срочно, если до вступления в силу, дней">{control => <input {...control} value={draft.urgentDays} inputMode="numeric"
        onChange={event => set("urgentDays")(event.target.value)} />}</Field>
      <Field label="День поиска возможностей">{control => <select {...control} value={draft.opportunityWeekday}
        onChange={event => set("opportunityWeekday")(event.target.value)}>
        {weekdayLabels.map((label, index) => <option key={label} value={String(index + 1)}>{label}</option>)}</select>}</Field>
      <Field label="Час поиска возможностей (Мадрид)">{control => <input {...control} value={draft.opportunityHour} inputMode="numeric"
        onChange={event => set("opportunityHour")(event.target.value)} />}</Field>
      <Field label="Срочно, если окно подачи закрывается через, дней">{control => <input {...control} value={draft.opportunityUrgentDays}
        inputMode="numeric" onChange={event => set("opportunityUrgentDays")(event.target.value)} />}</Field>
      <Field label="Срочно, если окно подачи открывается через, дней">{control => <input {...control} value={draft.opportunityOpeningDays}
        inputMode="numeric" onChange={event => set("opportunityOpeningDays")(event.target.value)} />}</Field>
      <Field label="Архивировать субтреды прогонов через, дней" hint="Пусто — не архивировать: субтреды остаются для истории">{control =>
        <input {...control} value={draft.archiveAfterDays} inputMode="numeric" onChange={event => set("archiveAfterDays")(event.target.value)} />}</Field>
      <Field label="Свои домены источников" wide hint="Через запятую, например gencat.cat; к официальным добавляются">{control =>
        <input {...control} value={draft.domains} onChange={event => set("domains")(event.target.value)} />}</Field>
      <Field label="Срок жизни запроса, минут">{control => <input {...control} value={draft.requestTtlMinutes} inputMode="numeric"
        onChange={event => set("requestTtlMinutes")(event.target.value)} />}</Field>
    </FieldGrid>
    <label className="ledger-radar-switch">
      <input type="checkbox" checked={draft.announceRuns} onChange={event => set("announceRuns")(event.target.checked)} />
      Писать в ленту основного чата о завершённых прогонах
    </label>
    <label className="ledger-radar-switch">
      <input type="checkbox" checked={draft.showThreads} onChange={event => set("showThreads")(event.target.checked)} />
      Показывать треды радара в списке BB (иначе они скрыты и открываются отсюда)
    </label>
    <div className="ledger-radar-actions"><Button type="submit" disabled={action.busy}>Сохранить настройки</Button></div>
    {action.feedback}
  </form>;
}
