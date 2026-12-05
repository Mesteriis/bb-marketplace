// The figures of the calculations for «Фискальный радар» (the `RadarCalculations` port): «IRPF»'s annual view of the
// previous and of today's year (20 s each), the activity and its end of the IRPF profile and the VAT regime of «Налоговое планирование». Reads
// only; a view that fails reads as «not counted», never as a zero.
import type { AnnualView } from "../../../core/irpf/contract.ts";
import type { RadarCalculations, VatRegime } from "../../../core/radar/profile.ts";
import { radarYear } from "../../../core/radar/years.ts";
import { profile } from "../../../core/tax-planning/model.ts";
import type { ImportDatabase } from "../import.ts";
import { noTargetNote } from "../irpf/service.ts";

const vatRegimes: Partial<Record<string, VatRegime>> = { "vat-general": "general", "vat-cash": "cash", "vat-simplified": "simplified", "vat-group": "group" };

/** The VAT regime of the one VAT profile of «Налоговое планирование» in force on `today`; none, several or unread — `null`. */
export function vatRegime(db: ImportDatabase, today: string): VatRegime | null {
  const rows = profiles(db, "vat").filter(row => row.startsOn <= today && (!row.endsBefore || row.endsBefore > today) && row.regime.rule !== "vat-annual");
  return rows.length === 1 ? vatRegimes[rows[0].regime.rule] ?? null : null;
}

const profiles = (db: ImportDatabase, family: string) => {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledger_tax_planning_profiles'").get()) return [];
  return db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE family=? ORDER BY id").all(family).flatMap(row => {
    try {
      const parsed = profile.safeParse(JSON.parse(String((row as { body: unknown }).body)));
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
};

/**
 * The activity of the IRPF profile (`irpf-direct`, common territory): the one in force or starting this year; with none,
 * the latest that ended (its end says «прекращена»); several at once or none at all — `null` (autónomo unknown).
 */
export function irpfActivity(db: ImportDatabase, today: string): RadarCalculations["activity"] {
  const rows = profiles(db, "irpf").flatMap(row => row.regime.rule === "irpf-direct" && row.regime.territory === "common"
    && row.regime.activity !== "other" ? [{ startsOn: row.startsOn, endsBefore: row.endsBefore, method: row.regime.method }] : []);
  const open = rows.filter(row => row.startsOn <= `${today.slice(0, 4)}-12-31` && (row.endsBefore === null || row.endsBefore > today));
  if (open.length > 1) return null;
  const chosen = open[0] ?? rows.filter(row => row.endsBefore !== null && row.endsBefore <= today)
    .sort((a, b) => b.endsBefore!.localeCompare(a.endsBefore!))[0];
  return chosen ? { startsOn: chosen.startsOn, method: chosen.method, endsBefore: chosen.endsBefore } : null;
}

/** How long «IRPF»'s annual view may take before the year reads «не ответил». */
export const annualTimeoutMs = 20_000;

export function radarCalculations(deps: { db: ImportDatabase; today(): string; annual(year: number): Promise<AnnualView>; timeoutMs?: number }) {
  return async (): Promise<RadarCalculations> => {
    const today = deps.today();
    const current = Number(today.slice(0, 4));
    const activity = irpfActivity(deps.db, today);
    const year = async (value: number) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"timeout">(resolve => {
        timer = setTimeout(() => resolve("timeout"), deps.timeoutMs ?? annualTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
      });
      const annual = await Promise.race([deps.annual(value).catch(() => null), late]).finally(() => clearTimeout(timer));
      return radarYear({ year: value, annual, ownData: annual !== null && annual !== "timeout" && !annual.notes.includes(noTargetNote(value)),
        activity });
    };
    const [previous, now] = await Promise.all([year(current - 1), year(current)]);
    return { activity, vatRegime: vatRegime(deps.db, today), previous, current: now };
  };
}
