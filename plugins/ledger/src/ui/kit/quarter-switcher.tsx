import { quarterTitle, shiftQuarter } from "./dates.ts";
import "./month-switcher.css";

/** `‹ 4 квартал 2026 ›`, drawn like the month switcher; a quarter is named by its first month (`2026-10`). */
export function QuarterSwitcher({ label = "Квартал", month, onChange }: { label?: string; month: string; onChange(month: string): void }) {
  return <div className="ledger-month-switcher" role="group" aria-label={label}>
    <button type="button" aria-label="Предыдущий квартал" onClick={() => onChange(shiftQuarter(month, -1))}>‹</button>
    <output aria-live="polite">{quarterTitle(month)}</output>
    <button type="button" aria-label="Следующий квартал" onClick={() => onChange(shiftQuarter(month, 1))}>›</button>
  </div>;
}
