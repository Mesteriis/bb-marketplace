// The rules of Ledger the radar watches, gathered from the modules that own them — each entry reads its value from
// that module, so the catalog never drifts from the calculation. No new «rule manager»: the modules stay the owners.
// `versioned` — a change is a new version of data with a preview (escaso valor thresholds); `code` — the calculation
// itself has to change («Нужна правка расчёта»), nothing is substituted automatically.
// assets.ts and low-value.ts import each other: the register of assets is evaluated first, as everywhere in Ledger.
import "../irpf/assets.ts";
import { jointReductionMinor } from "../irpf/family.ts";
import { annualObligation } from "../budget/mandatory.ts";
import { effectiveFrom, lawRules, type LowValueRule } from "../irpf/low-value.ts";
import { personalMinimum2026, scales2026, type Scale } from "../irpf/scales.ts";
import { invoiceRegime } from "../spain-tax/invoices.ts";
import { quotaOf } from "../spain-tax/quarter.ts";
import { dayText, euro } from "../spain-tax/text.ts";
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { advanceRatePercent, simplifiedAllowance } from "../tax-forecast/irpf.ts";
import { ruleMetadata } from "../tax-forecast/sources.ts";
import type { RulePath } from "./status.ts";

export type CatalogEntry = {
  id: string;
  module: string;
  /** What the value is. */
  quantity: string;
  /** The value in force in the code, in words. */
  value: string;
  sources: { label: string; url: string }[];
  /** The day the module was last checked against its sources; `null` — not recorded in the module. */
  reviewedOn: string | null;
  /** `info` — not coded in the calculations (taken from the operations): watched for the owner's information only. */
  path: RulePath;
};

const boe = (id: string) => `https://www.boe.es/buscar/act.php?id=${id}`;
const grouped = (whole: bigint) => whole.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
const percent = (bps: bigint) => `${(Number(bps) / 100).toString().replace(".", ",")} %`;
const scaleText = (scale: Scale) => scale.map(row => `${grouped(row.fromMinor / 100n)} € — ${percent(row.rateBps)}`).join("; ");

function allowanceText() {
  const probe = 100_000n;
  const huge = 10n ** 12n;
  const share = (year: number, quarter: number) => simplifiedAllowance(probe, year, quarter) * 100n / probe;
  const cap = (year: number, quarter: number) => simplifiedAllowance(huge, year, quarter).toString();
  return `${share(2026, 1)} %, не больше ${euro(cap(2026, 1))} в год; IV квартал 2026 — ${share(2026, 4)} %, не больше ${euro(cap(2026, 4))}`;
}

/** A threshold version in words, as the calculations take it: who set it, the sums, when it acts, its priority and basis. */
function versionText(rule: LowValueRule) {
  const start = effectiveFrom(rule);
  const when = rule.scope === "period"
    ? `налоговые периоды с ${start.slice(0, 4)}${rule.until ? ` по ${rule.until.slice(0, 4)}` : ""}`
    : `с ${dayText(start)}${rule.until ? ` по ${dayText(rule.until)}` : ""}`;
  return `${rule.setBy === "law" ? "закон" : "версия владельца"}: ${euro(rule.unitLimitMinor)} за единицу, ${euro(rule.annualCapMinor)} в год, `
    + `${when}, приоритет ${rule.priority} (${rule.priorityBasis})`;
}

/** The AEAT deadlines of 2026 the calculations use (filingDeadline, the model 100 instalments). */
function deadlinesText() {
  const quarters = [3, 6, 9, 12].map(month => dayText(filingDeadline(periodFor(2026, month, "quarterly"), "quarterly").dueOn));
  const annual = dayText(filingDeadline(periodFor(2026, 12, "annual"), "annual").dueOn);
  const [first, second] = annualObligation(2026, "100")!.instalments;
  return `130, 303, 349 за 2026: ${quarters.join(", ")}; 390: ${annual}; 100 за 2026: ${dayText(first.dueOn)} (60 %) и ${dayText(second.dueOn)} (40 %)`;
}

const forecastRules = ["irpf-direct", "irpf-modules", "irpf-aeat", "irpf-annual", "vat-general", "vat-cash", "vat-annual", "vat-simplified",
  "vat-group"] as const;

/** `thresholds` — the escaso valor versions the calculations apply now (the law's and the owner's), read by the adapter. */
export function ruleCatalog(thresholds: readonly LowValueRule[] = lawRules): CatalogEntry[] {
  const law = lawRules[0];
  const lisId = /BOE-A-\d{4}-\d+/u.exec(law.source)?.[0] ?? "BOE-A-2014-12328";
  const lirpf = { label: "LIRPF (BOE-A-2006-20764)", url: boe("BOE-A-2006-20764") };
  return [
    { id: "irpf.low-value", module: "irpf/low-value.ts", quantity: "Порог escaso valor: за единицу и лимит в год (ст. 12.3.e LIS)",
      value: thresholds.map(versionText).join("; "),
      sources: [{ label: law.source, url: boe(lisId) }], reviewedOn: null, path: "versioned" },
    { id: "irpf.scale.state-2026", module: "irpf/scales.ts", quantity: "Государственная шкала общей базы 2026 (ст. 63 LIRPF)",
      value: scaleText(scales2026.state), sources: [lirpf], reviewedOn: null, path: "code" },
    { id: "irpf.scale.catalonia-2026", module: "irpf/scales.ts", quantity: "Шкала Cataluña 2026 (ст. 611-1 Codi tributari, Decret-llei 5/2025)",
      value: scaleText(scales2026.catalonia), sources: [{ label: "DOGC", url: "https://dogc.gencat.cat/" }], reviewedOn: null, path: "code" },
    { id: "irpf.personal-minimum-2026", module: "irpf/scales.ts", quantity: "Mínimo personal (ст. 57 LIRPF)",
      value: euro(personalMinimum2026.toString()), sources: [lirpf], reviewedOn: null, path: "code" },
    { id: "irpf.joint-reduction", module: "irpf/family.ts", quantity: "Уменьшение базы при общей подаче (ст. 84.2.3.º LIRPF)",
      value: `${euro(jointReductionMinor.toString())} в год`, sources: [lirpf], reviewedOn: "2026-12-04", path: "code" },
    { id: "irpf.difficult-expenses", module: "tax-forecast/irpf.ts", quantity: "Gastos de difícil justificación (ст. 30.2.4 RIRPF, DA 67 LIRPF)",
      value: allowanceText(), sources: [{ label: "RIRPF (BOE-A-2007-6820)", url: boe("BOE-A-2007-6820") },
        { label: "RDL 43/2026 (BOE-A-2026-24701)", url: "https://www.boe.es/buscar/doc.php?id=BOE-A-2026-24701" }], reviewedOn: null, path: "code" },
    { id: "irpf.advance-130", module: "tax-forecast/irpf.ts", quantity: "Ставка аванса модели 130 (ст. 110 RIRPF, ст. 101.11 LIRPF)",
      value: `${advanceRatePercent.general} % чистого дохода; 2027 — ${advanceRatePercent.reduced2027} % при обороте 2025 ниже 250 000 €`,
      sources: [{ label: "RIRPF (BOE-A-2007-6820)", url: boe("BOE-A-2007-6820") }, lirpf], reviewedOn: null, path: "code" },
    { id: "spain-tax.vat-rates", module: "spain-tax/quarter.ts", quantity: "Ставки IVA (ст. 90–91 LIVA)",
      value: `${quotaOf(10_000n) / 100n} % (régimen general) зашито в квоте 303; 10 % и 4 % в расчётах не зашиты — для сведения`,
      sources: [{ label: "LIVA (BOE-A-1992-28740)", url: boe("BOE-A-1992-28740") }], reviewedOn: null, path: "code" },
    { id: "reta.contributions", module: "cashflow/envelopes.ts", quantity: "Взносы RETA по траншам дохода 2026 и база расчёта",
      value: "в расчётах не зашито: квота RETA берётся из подписки «Соцстрах» или последнего списания — сторожить для сведения",
      sources: [{ label: "Seguridad Social: cotización autónomos", url: "https://www.seg-social.es/" }], reviewedOn: null, path: "info" },
    { id: "aeat.deadlines", module: "tax-forecast/calendar.ts, budget/mandatory.ts", quantity: "Сроки подачи 130, 303, 349, 390, 100",
      value: deadlinesText(), sources: [{ label: "Calendario del contribuyente 2026",
        url: "https://sede.agenciatributaria.gob.es/Sede/ayuda/calendario-contribuyente.html" }], reviewedOn: null, path: "code" },
    { id: "spain-tax.invoice-regimes", module: "spain-tax/invoices.ts", quantity: "Режимы IVA счёта поставщика",
      value: invoiceRegime.options.join(", "), sources: [{ label: "LIVA (BOE-A-1992-28740)", url: boe("BOE-A-1992-28740") }], reviewedOn: null, path: "code" },
    ...forecastRules.map((rule): CatalogEntry => {
      const meta = ruleMetadata(rule);
      return { id: `tax-forecast.${rule}`, module: "tax-forecast/sources.ts", quantity: `Правило прогноза ${rule}`,
        value: `версия ${meta.version}`, sources: meta.sources.map(source => ({ label: `${source.id} ${source.provision}`, url: source.url })),
        reviewedOn: /\d{4}-\d{2}-\d{2}/u.exec(meta.version)?.[0] ?? null, path: "code" };
    }),
  ];
}

export const catalogEntry = (id: string) => ruleCatalog().find(row => row.id === id);

/** A finding touching a versioned rule goes the way of a version; a coded one needs a change of the calculation; one
 * touching only rules not coded (or none known) informs. */
export function rulePathOf(rules: readonly string[]): RulePath {
  const paths = rules.map(id => catalogEntry(id)?.path);
  if (paths.includes("versioned")) return "versioned";
  if (paths.includes("code")) return "code";
  return paths.includes("info") ? "info" : "code";
}

/** The versioned rule a finding touches, if any. */
export const versionedRuleOf = (rules: readonly string[]) => rules.find(id => catalogEntry(id)?.path === "versioned") ?? null;
