// «Периоды» (K3a, K3b): the one state of the periods — years, their quarters and months — with what freezes each, what
// changed after it, the period journal (who, when, what, why) and the guard. A quarter is closed without filing or reopened
// here through a preview (what is fixed, the warnings); nothing is forbidden in a closed period yet (K3c).
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { dryPage, type Change, type DryView, type Freeze, type PeriodsCheck, type PeriodsView } from "../../core/periods/contract.ts";
import type { journalLine } from "../../core/periods/contract.ts";
import type { z } from "zod";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Field } from "../kit/field.tsx";
import { romanQuarter } from "../../core/spain-tax/text.ts";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Notice } from "../kit/notice.tsx";
import { RowList } from "../kit/row-list.tsx";
import { documentSection, monthName, stateNames } from "./model.ts";
import "./periods.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type ClosePreview = { title: string; fixed: string[]; warnings: string[]; note: string; token: string };
/** The owner's actions on a quarter (K3b); absent — the screen only shows. Each refreshes the screen when done. */
export type PeriodActions = {
  previewClose(year: number, quarter: number): Promise<ClosePreview>;
  close(year: number, quarter: number, token: string): Promise<void>;
  previewReopen(year: number, quarter: number): Promise<{ text: string; token: string }>;
  reopen(year: number, quarter: number, reason: string, token: string): Promise<void>;
  /** K3c-7 review: «Снять остатки закрытия года» of a year reopened by a build before — its preview and the action. */
  previewReleaseYear?(year: number): Promise<ReleasePreview>;
  releaseYear?(year: number, token: string): Promise<void>;
};
export type ReleasePreview = { title: string; assets: string[]; figures: string[]; note: string; token: string };
/** K3c-1: the next portion of a period's lines «отказал бы» after `offset` (a quarter, or the year when `quarter` is null). */
export type DryPage = { lines: DryView[]; total: number };
/** The next portion after the last line seen (its id): a line written meanwhile repeats nothing, skips nothing. */
type DryLoader = (after: string) => Promise<DryPage>;
export type PeriodsScreenProps = { view: Data<PeriodsView>; check: Data<PeriodsCheck>; open(section: string): void; actions?: PeriodActions;
  loadDry?(year: number, quarter: number | null, after: string): Promise<DryPage> };
type JournalLine = z.output<typeof journalLine>;
const actionNames: Record<JournalLine["action"], string> = { closed: "Закрыто", filed: "Подано", closed_year: "Год закрыт", reopened: "Переоткрыто", superseded: "Заменено" };
const at = (value: string) => `${formatDay(value.slice(0, 10))} ${value.slice(11, 16)}`;

/** The period journal of a level, in order: what, who, when, why. */
function Journal({ label, rows }: { label: string; rows: readonly JournalLine[] }) {
  if (!rows.length) return null;
  return <Disclosure label={`${label}: записей ${rows.length}`}>
    <RowList label={label} items={rows.map((row, index) => ({ id: String(index), title: `${actionNames[row.action]}: ${row.label}`,
      detail: `${row.actor === "ledger" ? "Ledger" : row.actor} · ${at(row.at)}${row.reason ? ` · ${row.reason === "migration" ? "перенос при обновлении" : `причина: ${row.reason}`}` : ""}` }))} />
  </Disclosure>;
}

/**
 * K3c-7 review: the leftovers of a year reopened by a build before (write-offs no filing holds) are taken off only by the
 * owner — the preview names each and the figures before and after; nothing is recalculated by itself.
 */
function YearRelease({ year, actions, released }: { year: number; actions: PeriodActions; released(year: number): void }) {
  const [preview, setPreview] = useState<ReleasePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const message = (error: unknown) => error instanceof Error ? error.message : "Запрос не выполнен.";
  if (!actions.previewReleaseYear || !actions.releaseYear) return null;
  const shut = () => { setPreview(null); requestAnimationFrame(() => opener.current?.focus()); };
  return <div className="ledger-periods-actions">
    <Button ref={opener} rank="secondary" disabled={busy} onClick={() => {
      setFailure(null);
      setBusy(true);
      actions.previewReleaseYear!(year).then(setPreview, error => setFailure(message(error))).finally(() => setBusy(false));
    }}>Снять остатки закрытия года</Button>
    {failure && <Notice tone="error">{failure}</Notice>}
    {preview && <ConfirmDialog title={preview.title} confirm="Снять остатки" busy={busy} onCancel={shut}
      onConfirm={() => { setBusy(true); actions.releaseYear!(year, preview.token).then(() => {
        // The opener is gone with the leftovers: the screen puts the focus on the year's heading once the view without them
        // is drawn (K3d, review r2 of K3c-7; tails of K3: a frame loop lost it when the reload took longer).
        released(year);
        setPreview(null);
      }, error => { shut(); setFailure(message(error)); }).finally(() => setBusy(false)); }}>
      <div className="ledger-periods-dialog-body" role="region" aria-label={`Остатки закрытия: ${year} год`} tabIndex={0} data-dialog-scroll>
        <p>{preview.note}</p>
        <RowList label={`Снимается: ${year} год`} items={preview.assets.map((row, index) => ({ id: String(index), title: row }))} />
        <RowList label={`Как изменятся числа: ${year} год`} items={preview.figures.map((row, index) => ({ id: String(index), title: row }))} />
      </div>
    </ConfirmDialog>}
  </div>;
}

type Dialog = { kind: "close"; preview: ClosePreview } | { kind: "reopen"; text: string; token: string; reason: string };

/** «Закрыть без подачи» / «Переоткрыть» of a quarter: the preview first, then the action with its token. */
function QuarterActions({ year, quarter, name, closed, open, actions }: { year: number; quarter: number; name: string; closed: boolean; open: boolean;
  actions: PeriodActions }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The button that opened the dialog gets the focus back when it closes (review 1, finding 6): remembered at the click,
  // returned once the dialog is gone and the buttons are enabled again — never left to what had the focus when the dialog
  // opened (the button is disabled while the preview loads and loses it). Gone after the action — the quarter's first one.
  const opener = useRef<HTMLButtonElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const [returning, setReturning] = useState(false);
  useLayoutEffect(() => {
    if (dialog || busy || !returning) return;
    setReturning(false);
    const target = opener.current?.isConnected && !opener.current.disabled ? opener.current : area.current?.querySelector<HTMLButtonElement>("button:not([disabled])");
    target?.focus();
  }, [dialog, busy, returning]);
  const remember = (event: MouseEvent<HTMLButtonElement>) => { opener.current = event.currentTarget; };
  const shut = () => { setReturning(true); setDialog(null); };
  const message = (error: unknown) => error instanceof Error ? error.message : "Запрос не выполнен.";
  const start = (load: () => Promise<Dialog>) => {
    setFailure(null);
    setBusy(true);
    load().then(setDialog, error => setFailure(message(error))).finally(() => setBusy(false));
  };
  const confirm = (run: () => Promise<void>) => {
    setBusy(true);
    run().then(shut, error => { shut(); setFailure(message(error)); }).finally(() => setBusy(false));
  };
  if (!closed && !open) return failure ? <Notice tone="error">{failure}</Notice> : null;
  return <div className="ledger-periods-actions" ref={area}>
    {open && <Button rank="secondary" disabled={busy} onClick={event => { remember(event); start(async () => ({ kind: "close", preview: await actions.previewClose(year, quarter) })); }}>
      Закрыть без подачи</Button>}
    {closed && <Button rank="secondary" disabled={busy} onClick={event => { remember(event); start(async () => ({ kind: "reopen", ...await actions.previewReopen(year, quarter), reason: "" })); }}>
      Переоткрыть</Button>}
    {failure && <Notice tone="error">{failure}</Notice>}
    {dialog?.kind === "close" && <ConfirmDialog title={dialog.preview.title} confirm="Закрыть квартал" busy={busy}
      onCancel={shut} onConfirm={() => confirm(() => actions.close(year, quarter, dialog.preview.token))}>
      {/* The composition scrolls inside the dialog (dozens of warnings on real data): the title and the buttons stay in view. */}
      <div className="ledger-periods-dialog-body" role="region" aria-label={`Состав закрытия: ${name}`} tabIndex={0} data-dialog-scroll>
        <p>{dialog.preview.note}</p>
        {dialog.preview.fixed.length > 0 && <RowList label={`Будет зафиксировано: ${name}`} items={dialog.preview.fixed.map((row, index) => ({ id: String(index), title: row }))} />}
        {dialog.preview.warnings.length > 0 && <Notice tone="warning" label={`Предупреждения: ${dialog.preview.warnings.length}`}>
          {/* The same text may come twice (one counterparty's documents): keyed by place, never by text. */}
          <ul className="ledger-periods-list">{dialog.preview.warnings.map((row, index) => <li key={index}>{row}</li>)}</ul>
        </Notice>}
      </div>
    </ConfirmDialog>}
    {dialog?.kind === "reopen" && <ConfirmDialog title={`Переоткрыть ${name}`} confirm="Переоткрыть" busy={busy} canConfirm={dialog.reason.trim() !== ""}
      onCancel={shut} onConfirm={() => confirm(() => actions.reopen(year, quarter, dialog.reason, dialog.token))}>
      <p>{dialog.text}</p>
      <Field label="Причина переоткрытия" hint="Обязательно: причина остаётся в журнале периода.">
        {control => <textarea {...control} rows={3} maxLength={500} value={dialog.reason} onChange={event => setDialog({ ...dialog, reason: event.target.value })} />}
      </Field>
    </ConfirmDialog>}
  </div>;
}

/** A month without freezes of its own: its state comes from the quarter or the year (K3a review, finding 5). */
const inherited: Record<PeriodsView["years"][number]["state"], string> = { open: "Заморозок нет", closed: "Своих заморозок нет: закрыт вместе с кварталом",
  filed: "Своих заморозок нет: подан вместе с кварталом", closed_year: "Своих заморозок нет: закрыт вместе с годом" };
/** K3c-1, the dry mode: what K3c would have refused at the writes of this period — said plainly that nothing is refused.
 * The period brings its count and its latest lines (newest first); «Показать все» reads the rest in portions. */
function WouldRefuse({ name, rows, total, more }: { name: string; rows: readonly DryView[]; total: number; more?: DryLoader }) {
  const [loaded, setLoaded] = useState<readonly DryView[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const count = useRef<HTMLParagraphElement>(null);
  const [all, setAll] = useState(false);
  // The last portion takes the button away: the focus goes to the count it changed.
  useEffect(() => { if (all) count.current?.focus(); }, [all]);
  if (!total) return null;
  const shown = [...rows, ...loaded];
  const list = <RowList label={`K3c отказал бы: ${name}`} items={shown.map(row => ({ id: row.id, title: row.text,
    detail: `${at(row.at)} · путь: ${row.path}${row.preliminary ? " · правило предварительное" : ""}` }))} />;
  const left = total - shown.length;
  const load = async () => {
    if (!more || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const page = await more(shown.at(-1)!.id);
      setLoaded(now => [...now, ...page.lines]);
      if (shown.length + page.lines.length >= page.total) setAll(true);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Строки не загрузились.");
    } finally {
      setBusy(false);
    }
  };
  return <Notice tone="info" label={`K3c отказал бы: ${name}`}>
    <p ref={count} tabIndex={-1}>K3c отказал бы: {total}{left > 0 ? `, показаны последние ${shown.length}` : ""}. Сейчас ничего не запрещается — это сухой
      режим: так выглядели бы отказы, когда их включат.</p>
    {/* K3c-3: past the first lines the list scrolls in its own named region; the page keeps its size. */}
    {loaded.length ? <div className="ledger-periods-dialog-body" role="region" aria-label={`K3c отказал бы: ${name} — все строки`} tabIndex={0}>{list}</div> : list}
    {failure && <Notice tone="error">{failure}</Notice>}
    {more && left > 0 && <Button rank="secondary" aria-busy={busy} onClick={() => void load()}>{`Показать ещё ${Math.min(dryPage, left)} (осталось ${left})`}</Button>}
  </Notice>;
}

const freezeText = (row: Freeze) => `${row.label}${row.on ? ` · ${formatDay(row.on)}` : ""}`;

function Changes({ label, rows, open }: { label: string; rows: readonly Change[]; open(section: string): void }) {
  if (!rows.length) return null;
  // Keyed by place: the same text may come twice (one counterparty's documents).
  return <RowList label={label} items={rows.map((row, index) => ({ id: String(index), title: row.text,
    ...row.document ? { action: { label: "Открыть раздел", accessibleName: `Открыть раздел документа ${row.document}`, onClick: () => open(documentSection(row.document!)) } } : {} }))} />;
}

export function PeriodsScreen({ view, check, open, actions, loadDry }: PeriodsScreenProps) {
  // A year whose leftovers were released: its heading takes the focus when a view without them is drawn — the reload may
  // show «Загрузка…» in between and take any time; the dialog's own return to its (removed) opener comes before.
  // The action answers after its reload: the view may be the new one already when the year is named — both start the landing.
  const [landing, setLanding] = useState<number | null>(null);
  useEffect(() => {
    if (landing === null || view.status !== "ready") return;
    const own = view.value.years.find(row => row.year === landing);
    if (own?.changed.some(row => row.kind === "reopen")) return;
    setLanding(null);
    document.getElementById(`ledger-periods-year-${landing}`)?.focus();
  }, [view, landing]);
  const dryOf = (year: number, quarter: number | null): DryLoader | undefined => loadDry && (after => loadDry(year, quarter, after));
  // A refreshed view starts the period's list again from its latest lines.
  const dryKey = (rows: readonly DryView[], total: number) => `${total}:${rows[0]?.at ?? ""}`;
  return <section className="ledger-periods" aria-label="Периоды">
    <p className="ledger-periods-muted">Единое состояние периодов и журнал периода: закрытие расчёта месяца по договору, поданные 130, 303 и 349,
      архив AEAT, закрытый год IRPF. Квартал без подачи можно закрыть здесь: закрытие фиксирует состояние и показывает «изменено после закрытия»,
      но правки в закрытом периоде пока не запрещает. Год закрывается и открывается в «IRPF».</p>
    {check.status === "error" && <Notice tone="error">{check.message}</Notice>}
    {check.status === "ready" && (check.value.ok
      ? <Notice tone="info" label="Заморозки согласованы">Заморозки согласованы между собой.</Notice>
      : <Notice tone="warning" label="Заморозки расходятся">
        <ul className="ledger-periods-list">{check.value.findings.map((row, index) => <li key={index}><strong>{row.period}.</strong> {row.text}</li>)}</ul>
      </Notice>)}
    {view.status === "ready" && view.value.dryCount > 0 && <Notice tone="info" label="K3c (сухой режим)">
      K3c отказал бы: {view.value.dryCount}. Сейчас ничего не запрещается — строки ниже у своих периодов.</Notice>}
    {view.status === "loading" && <p role="status">Загрузка периодов…</p>}
    {view.status === "error" && <Notice tone="error">{view.message}</Notice>}
    {view.status === "ready" && (view.value.years.length ? view.value.years.map(year =>
      <section key={year.year} className="ledger-periods-year" aria-label={`${year.year} год`}>
        <h2 id={`ledger-periods-year-${year.year}`} tabIndex={-1}>{year.year} год <span className="ledger-periods-state" data-state={year.state}>{stateNames[year.state]}</span></h2>
        {year.frozen.length > 0 && <RowList label={`Заморозки ${year.year} года`} items={year.frozen.map((row, index) => ({ id: String(index), title: freezeText(row) }))} />}
        {year.notes?.length ? <RowList label={`Сверить с поданной формой: ${year.year} год`} items={year.notes.map((row, index) => ({ id: String(index), title: row }))} /> : null}
        <Changes label={`Изменено после заморозки ${year.year} года`} rows={year.changed} open={open} />
        {actions && year.changed.some(row => row.kind === "reopen") && <YearRelease year={year.year} actions={actions} released={setLanding} />}
        <Journal label={`Журнал ${year.year} года`} rows={year.journal} />
        <WouldRefuse key={dryKey(year.dry, year.dryTotal)} name={`${year.year} год`} rows={year.dry} total={year.dryTotal} more={dryOf(year.year, null)} />
        {year.quarters.map(quarter => {
          const name = `${romanQuarter[quarter.quarter - 1]} квартал ${year.year}`;
          const changed = quarter.changed.length + quarter.months.reduce((sum, month) => sum + month.changed.length, 0);
          return <Disclosure key={quarter.quarter} label={`${name} · ${stateNames[quarter.state]}${changed ? ` · изменено после заморозки: ${changed}` : ""}${quarter.dryTotal ? ` · K3c отказал бы: ${quarter.dryTotal}` : ""}`}>
            {quarter.frozen.length > 0 && <RowList label={`Заморозки: ${name}`} items={quarter.frozen.map((row, index) => ({ id: String(index), title: freezeText(row),
              ...row.provisional ? { meta: "не подтверждено" } : {} }))} />}
            {/* K3d-6b: a replacement or an early declaration — a note for the reconciliation, no state of the guard. */}
            {quarter.notes?.length ? <RowList label={`Сверить с поданной формой: ${name}`} items={quarter.notes.map((row, index) => ({ id: String(index), title: row }))} /> : null}
            <Changes label={`Изменено после заморозки: ${name}`} rows={quarter.changed} open={open} />
            <WouldRefuse key={dryKey(quarter.dry, quarter.dryTotal)} name={name} rows={quarter.dry} total={quarter.dryTotal} more={dryOf(year.year, quarter.quarter)} />
            {actions && year.state !== "closed_year" && <QuarterActions year={year.year} quarter={quarter.quarter} name={name} actions={actions}
              closed={quarter.frozen.some(row => row.kind === "quarter_close")} open={quarter.state === "open"} />}
            <Journal label={`Журнал периода: ${name}`} rows={[...quarter.journal, ...quarter.months.flatMap(month => month.journal)]
              .sort((a, b) => a.at.localeCompare(b.at))} />
            <RowList label={`Месяцы: ${name}`} items={quarter.months.map(month => ({ id: month.month, title: monthName(month.month),
              detail: month.frozen.length ? month.frozen.map(freezeText).join("; ") : inherited[month.state],
              meta: month.contracts && month.contracts.closed < month.contracts.total
                ? `${stateNames[month.state]} · закрыто договоров: ${month.contracts.closed} из ${month.contracts.total}` : stateNames[month.state] }))} />
            {/* A month's changes under its own name (K3a review, finding 5): never after the three months unnamed. */}
            {quarter.months.filter(month => month.changed.length).map(month => <section key={month.month} className="ledger-periods-month" aria-label={`Изменено после заморозки: ${monthName(month.month)}`}>
              <h3>{monthName(month.month)}: изменено после заморозки</h3>
              <Changes label={`Изменено после заморозки: ${monthName(month.month)}`} rows={month.changed} open={open} />
            </section>)}
          </Disclosure>;
        })}
      </section>) : <EmptyState>Периодов нет.</EmptyState>)}
  </section>;
}
