// Tax residence by year and by country (slice C): which country taxes the owner as a resident that year — Spain and
// Russia each have their own status — and whether what is foreign to the Spanish return (Russia, ЭКОС in Spain) counts
// or stays for reference. Slices A and B read the country of residence it gives.
import { z } from "zod";

const status = z.enum(["resident", "nonresident"]);
export const taxResidence = z.strictObject({
  year: z.int().min(2000).max(2100),
  es: z.strictObject({ status }),
  /** `daysInRussia` — the owner's count of days in Russia that year (art. 207.2 НК РФ: 183 in 12 months), optional. */
  ru: z.strictObject({ status, daysInRussia: z.int().min(0).max(366).nullable() }),
  source: z.string().trim().min(1).max(500),
  /** `needs_review` until PBA and the lawyers confirm. */
  review: z.enum(["needs_review", "confirmed"]),
  /** «Учитывать в расчётах»: the foreign part enters the year's model 100 result. Off by default. */
  includeForeign: z.boolean(),
});
export type TaxResidence = z.output<typeof taxResidence>;

/** The record of slices A and B (4373601e, 709cad18): one country. */
const legacyResidence = z.strictObject({
  year: z.int().min(2000).max(2100), country: z.enum(["ES", "RU"]), source: z.string().trim().min(1).max(500),
  review: z.enum(["needs_review", "confirmed"]), includeForeign: z.boolean(),
});

/** A stored record in either form; `null` when it does not read. */
export function readResidence(value: unknown): TaxResidence | null {
  const current = taxResidence.safeParse(value);
  if (current.success) return current.data;
  const legacy = legacyResidence.safeParse(value).data;
  if (!legacy) return null;
  const spain = legacy.country === "ES";
  return { year: legacy.year, es: { status: spain ? "resident" : "nonresident" },
    ru: { status: spain ? "nonresident" : "resident", daysInRussia: null }, source: legacy.source, review: legacy.review,
    includeForeign: legacy.includeForeign };
}

/** The country the Spanish taxes count under: Spain when resident there, Russia when only there. */
export const residenceCountry = (row: TaxResidence): "ES" | "RU" => row.es.status === "resident" || row.ru.status !== "resident" ? "ES" : "RU";

export function residenceFor(rows: readonly TaxResidence[], year: number): TaxResidence & { stored: boolean; country: "ES" | "RU" } {
  const own = rows.find(row => row.year === year);
  if (own) return { ...own, country: residenceCountry(own), stored: true };
  return { year, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, country: "ES", review: "needs_review",
    includeForeign: false, stored: false,
    source: "По умолчанию: налоговый резидент Испании, нерезидент России (решение владельца), ждёт PBA и юристов." };
}

/** Days in Russia against the status: 183 or more and «nonresident», or fewer and «resident» — said, never decided. */
export function residenceWarning(row: TaxResidence): string | null {
  const days = row.ru.daysInRussia;
  if (days === null) return null;
  if (days >= 183 && row.ru.status === "nonresident") return `${days} дней в России — 183 и больше (ст. 207 п. 2 НК РФ): проверьте статус нерезидента.`;
  if (days < 183 && row.ru.status === "resident") return `${days} дней в России — меньше 183 (ст. 207 п. 2 НК РФ): проверьте статус резидента.`;
  return null;
}
