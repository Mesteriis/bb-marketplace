import { z } from "zod";
import { calendarMonthDays, type BillingCalendar } from "./calendar.ts";

const calendarResource = z.object({
  schema_version: z.literal(1),
  year: z.int().min(1).max(9999),
  timezone: z.literal("Europe/Moscow"),
  weekly_hours: z.literal(40),
  provenance: z.array(z.object({
    title: z.string().trim().min(1),
    url: z.url({ protocol: /^https$/ }).refine(url => {
      if (!URL.canParse(url)) return false;
      const parsed = new URL(url);
      return !parsed.username && !parsed.password;
    }),
    checked_at: z.iso.date(),
  })).min(1),
  days: z.record(z.iso.date(), z.int().min(0).max(8)),
});

/**
 * Expands the decoded public MacTower RussianWorkCalendar v1 resource.
 * Confirmation attests that the supplied source has the complete exception table.
 */
export function importMacTowerCalendar(month: string, document: unknown, confirmed: boolean): BillingCalendar | undefined {
  if (confirmed !== true) return;
  const parsed = calendarResource.safeParse(document);
  if (!parsed.success) return;

  const resource = parsed.data;
  const year = String(resource.year).padStart(4, "0");
  if (month.slice(0, 4) !== year || Object.keys(resource.days).some(date => !date.startsWith(`${year}-`))) return;

  const days: Record<string, boolean> = {};
  for (const { date, weekday } of calendarMonthDays(month)) {
    const hours = resource.days[date] ?? (weekday === 0 || weekday === 6 ? 0 : 8);
    days[date] = hours > 0;
  }
  if (Object.keys(days).length === 0) return;
  return { source: `MacTower RussianWorkCalendar v1 (${year})`, confirmed, days };
}
