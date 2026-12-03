// Tax residence by year (slice C sets it on a screen): which country taxes the owner's worldwide income that year, and
// whether what is foreign to it (Russia, ЭКОС in Spain) counts or stays for reference. Slice A only reads it.
import { z } from "zod";

export const taxResidence = z.strictObject({
  year: z.int().min(2000).max(2100), country: z.enum(["ES", "RU"]),
  source: z.string().trim().min(1).max(500),
  /** `needs_review` until PBA and the lawyers confirm. */
  review: z.enum(["needs_review", "confirmed"]),
  /** «Учитывать в расчётах»: the foreign part enters envelopes, the tax target and «Отложить». Off by default. */
  includeForeign: z.boolean(),
});
export type TaxResidence = z.output<typeof taxResidence>;

export function residenceFor(rows: readonly TaxResidence[], year: number): TaxResidence & { stored: boolean } {
  const own = rows.find(row => row.year === year);
  if (own) return { ...own, stored: true };
  return { year, country: "ES", review: "needs_review", includeForeign: false, stored: false,
    source: "По умолчанию: налоговый резидент Испании (решение владельца), ждёт PBA и юристов." };
}
