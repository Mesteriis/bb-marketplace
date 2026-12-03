import { useEffect, useState, type FormEvent } from "react";
import type { QuarterVersion } from "../../core/export/model.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import "./reporting.css";

type Period = { id: string; taxpayerId: string; year: number; code: string };

/** Packages saved to the AEAT archive for the taxpayer, newest first, each opened as its ZIP. */
export function ArchivedQuarters({ taxpayerId, load, open, openQuarter }: {
  taxpayerId: string;
  load(): Promise<readonly QuarterVersion[]>;
  open(id: string): Promise<void>;
  openQuarter(): void;
}) {
  const [rows, setRows] = useState<readonly QuarterVersion[] | string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    load().then(value => { if (current) setRows(value.filter(row => row.taxpayerId === taxpayerId)); },
      problem => { if (current) setRows(problem instanceof Error ? problem.message : "Не удалось загрузить пакеты."); });
    return () => { current = false; };
  }, [load, taxpayerId]);
  async function openRow(id: string) {
    setBusy(true);
    setError("");
    try {
      await open(id);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Не удалось открыть пакет.");
    } finally {
      setBusy(false);
    }
  }
  const sorted = Array.isArray(rows) ? [...rows].sort((a, b) => b.year - a.year || b.quarter - a.quarter || b.version - a.version) : [];
  return <section className="ledger-reporting-block" aria-label="Архив пакетов">
    <div className="ledger-reporting-head">
      <h2>Архив пакетов</h2>
      <Button rank="quiet" onClick={openQuarter}>К квартальному пакету</Button>
    </div>
    {rows === undefined ? <p role="status">Загрузка пакетов…</p>
      : typeof rows === "string" ? <Notice tone="error">{rows}</Notice>
      : sorted.length ? <DataTable label="Пакеты в архиве" columns={[
        { key: "period", label: "Квартал" }, { key: "version", label: "Версия" }, { key: "project", label: "Проект" },
        { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "packages", rows: sorted.map(row => ({ id: row.id, cells: {
        period: `${row.quarter} квартал ${row.year}`, version: `Версия ${row.version}`, project: row.projectId,
        action: <Button rank="quiet" disabled={busy} aria-label={`Открыть пакет: ${row.quarter} квартал ${row.year}, версия ${row.version}`}
          onClick={() => void openRow(row.id)}>Открыть</Button>,
      } })) }]} />
      : <EmptyState>В архиве пока нет пакетов этого предпринимателя.</EmptyState>}
    {error && <Notice tone="error">{error}</Notice>}
  </section>;
}

/** The year's AEAT periods of the taxpayer to choose from, and a form for a new one behind a button. */
export function PeriodForm({ taxpayerId, year, periods, selectedId, onSelect, create }: {
  taxpayerId: string; year: number; periods: readonly Period[]; selectedId?: string;
  onSelect(id: string): void;
  create(input: { taxpayerId: string; year: number; code: string }): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await create({ taxpayerId, year: Number(values.get("year")), code: String(values.get("code") ?? "").trim() });
      setOpen(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Не удалось создать период AEAT.");
    } finally {
      setBusy(false);
    }
  }
  return <section className="ledger-reporting-block" aria-label="Периоды AEAT">
    <div className="ledger-reporting-head">
      <h2>Периоды AEAT · {year}</h2>
      <Button rank="secondary" aria-expanded={open} onClick={() => setOpen(value => !value)}>Новый период</Button>
    </div>
    {periods.length > 1 && <Field label="Период AEAT">{control => <select {...control} value={selectedId ?? ""} onChange={event => onSelect(event.currentTarget.value)}>
      {periods.map(row => <option key={row.id} value={row.id}>{row.year} · {row.code}</option>)}
    </select>}</Field>}
    {open && <form onSubmit={event => void submit(event)} aria-label="Новый период AEAT">
      <fieldset className="ledger-reporting-form" disabled={busy}>
        <FieldGrid>
          <Field label="Налогоплательщик">{control => <input {...control} value={taxpayerId} readOnly />}</Field>
          <Field label="Год">{control => <input {...control} name="year" type="number" defaultValue={year} min={1} max={9999} required />}</Field>
          <Field label="Код периода" hint="Например, 4T">{control => <input {...control} name="code" required maxLength={8} />}</Field>
        </FieldGrid>
        <div><Button rank="secondary" type="submit">Создать период AEAT</Button></div>
      </fieldset>
    </form>}
    {error && <Notice tone="error">{error}</Notice>}
  </section>;
}
