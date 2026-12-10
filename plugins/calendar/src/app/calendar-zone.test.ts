import { expect, it } from "vitest";
import { zoneDay, zoneTime, zonedInstant } from "./calendar-zone";

it("пересчитывает один момент и полночь трёх городов", () => {
  const instant = "2026-12-10T21:15:00Z";
  expect(zoneTime(instant, "Europe/Madrid")).toBe("22:15");
  expect(zoneDay(instant, "Europe/Moscow")).toBe("2026-12-11");
  expect(zoneTime(instant, "Asia/Yerevan")).toBe("01:15");
});
it("учитывает оба осенних смещения и отвергает пропуск часа весной", () => {
  expect(zonedInstant("2026-10-25T02:30", "Europe/Madrid")).toBe("2026-10-25T00:30:00.000Z");
  expect(zonedInstant("2026-10-25T02:30", "Europe/Madrid","2026-10-25T01:30:43Z")).toBe("2026-10-25T01:30:43.000Z");
  expect(() => zonedInstant("2026-03-29T02:30", "Europe/Madrid")).toThrow();
});
