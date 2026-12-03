import "./month-switcher.css";

/** `‹ 2026 ›`, drawn like the month switcher. */
export function YearSwitcher({ label = "Год", year, onChange }: { label?: string; year: number; onChange(year: number): void }) {
  return <div className="ledger-month-switcher" role="group" aria-label={label}>
    <button type="button" aria-label="Предыдущий год" onClick={() => onChange(year - 1)}>‹</button>
    <output aria-live="polite">{year}</output>
    <button type="button" aria-label="Следующий год" onClick={() => onChange(year + 1)}>›</button>
  </div>;
}
