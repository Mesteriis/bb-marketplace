// The figures of the calculations for «Фискальный радар» (the `RadarCalculations` port): «IRPF»'s annual view of the
// previous and of today's year, the activity of the IRPF profile and the VAT regime of «Налоговое планирование». Reads
// only; a view that fails reads as «not counted», never as a zero.
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import type { AnnualView } from "../../../core/irpf/contract.ts";
import type { RadarCalculations, VatRegime } from "../../../core/radar/profile.ts";
import { radarYear } from "../../../core/radar/years.ts";
import { profile } from "../../../core/tax-planning/model.ts";
import type { ImportDatabase } from "../import.ts";
import { noTargetNote } from "../irpf/service.ts";

const vatRegimes: Partial<Record<string, VatRegime>> = { "vat-general": "general", "vat-cash": "cash", "vat-simplified": "simplified", "vat-group": "group" };

/** The VAT regime of the one VAT profile of «Налоговое планирование» in force on `today`; none, several or unread — `null`. */
export function vatRegime(db: ImportDatabase, today: string): VatRegime | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledger_tax_planning_profiles'").get()) return null;
  const rows = db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE family='vat' ORDER BY id").all().flatMap(row => {
    try {
      const parsed = profile.safeParse(JSON.parse(String((row as { body: unknown }).body)));
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  }).filter(row => row.startsOn <= today && (!row.endsBefore || row.endsBefore > today) && row.regime.rule !== "vat-annual");
  return rows.length === 1 ? vatRegimes[rows[0].regime.rule] ?? null : null;
}

export function radarCalculations(deps: { db: ImportDatabase; today(): string; annual(year: number): Promise<AnnualView>;
  /** The cashflow's input: the IRPF regime of the activity (method, start, whether a profile stands behind it). */
  regime(): Promise<CashflowInput["regime"]> }) {
  return async (): Promise<RadarCalculations> => {
    const today = deps.today();
    const current = Number(today.slice(0, 4));
    const regime = await deps.regime().catch(() => null);
    // Without an IRPF profile the cashflow assumes one from 1 January: an assumption, not the owner's autónomo.
    const activity = regime?.startsOn ? { startsOn: regime.startsOn, method: regime.method } : null;
    const year = async (value: number) => {
      const annual = await deps.annual(value).catch(() => null);
      return radarYear({ year: value, annual, ownData: annual !== null && !annual.notes.includes(noTargetNote(value)),
        activityStartsOn: activity?.startsOn ?? null });
    };
    const [previous, now] = await Promise.all([year(current - 1), year(current)]);
    return { activity, vatRegime: vatRegime(deps.db, today), previous, current: now };
  };
}
