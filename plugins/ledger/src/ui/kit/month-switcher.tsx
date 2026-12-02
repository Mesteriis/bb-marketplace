import { monthTitle, shiftMonth } from "./dates.ts";
import "./month-switcher.css";

/** `‹ Ноябрь 2026 ›`: month ids stay ISO (`2026-11`). */
export function MonthSwitcher({ label = "Расчётный месяц", month, onChange, disabled }: {
  label?: string;
  month: string;
  onChange(month: string): void;
  disabled?: boolean;
}) {
  return <div className="ledger-month-switcher" role="group" aria-label={label}>
    <button type="button" aria-label="Предыдущий месяц" disabled={disabled} onClick={() => onChange(shiftMonth(month, -1))}>‹</button>
    <output aria-live="polite">{monthTitle(month)}</output>
    <button type="button" aria-label="Следующий месяц" disabled={disabled} onClick={() => onChange(shiftMonth(month, 1))}>›</button>
  </div>;
}
