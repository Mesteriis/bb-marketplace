import { describe, expect, it } from "vitest";
import { surfaceVerdict } from "./surface-verdict.ts";

// Правило отказа по умолчанию (data-schema.md §7, T427 D-01): поверхность доказана ТОЛЬКО при available = 1.
const row = (available: boolean | null, detail: string) => ({ nodeId: "n1", surface: "B2", available, detail, probedAt: 1, sdkVersion: null }) as never;

describe("surfaceVerdict(row | null)", () => {
  it("available=1 (found, found_partial, accepted, client_reported) → proven", () => {
    for (const detail of ["found", "found_partial", "accepted", "client_reported"]) expect(surfaceVerdict(row(true, detail)), detail).toBe("proven");
  });
  it("absent — только detail absent или host_rejected (доказанное отсутствие)", () => {
    for (const detail of ["absent", "host_rejected"]) expect(surfaceVerdict(row(false, detail)), detail).toBe("absent");
  });
  it("T428: probe_failed (available=0) → unknown: сбой проверки не доказывает отсутствия", () => {
    expect(surfaceVerdict(row(false, "probe_failed"))).toBe("unknown");
  });
  it("available=0 с прочим detail (client_reported, found) → unknown", () => {
    for (const detail of ["client_reported", "found", "accepted"]) expect(surfaceVerdict(row(false, detail)), detail).toBe("unknown");
  });
  it("available=NULL (not_probed, probe_failed) → unknown, а не «не блокировать»", () => {
    for (const detail of ["probe_failed", "not_probed"]) expect(surfaceVerdict(row(null, detail)), detail).toBe("unknown");
  });
  it("строки нет → unknown", () => {
    expect(surfaceVerdict(null)).toBe("unknown");
    expect(surfaceVerdict(undefined as never)).toBe("unknown");
  });
  it("недопустимая строка (available не логическое и не null, чужой объект) → unknown, не proven", () => {
    for (const bad of [{ available: 1 }, { available: "1" }, { available: 2 }, {}, { available: undefined }, "x", 5]) {
      expect(surfaceVerdict(bad as never), JSON.stringify(bad)).toBe("unknown");
    }
  });
  it("T503 N-03: available=1 с detail absent или host_rejected (противоречивая строка) → unknown, не proven", () => {
    for (const detail of ["absent", "host_rejected"]) expect(surfaceVerdict(row(true, detail)), detail).toBe("unknown");
  });
  it("available=1 с detail not_probed или probe_failed — противоречивая строка → unknown", () => {
    expect(surfaceVerdict(row(true, "not_probed"))).toBe("unknown");
    expect(surfaceVerdict(row(true, "probe_failed"))).toBe("unknown");
  });
});
