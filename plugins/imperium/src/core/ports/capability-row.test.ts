import { describe, expect, it } from "vitest";
import { CAPABILITY_DETAIL_CODES, CapabilityRowSchema } from "./index.ts";

// Литералы перенесены вручную: data-schema.md §7 (adapter_capability, T325 п.5), ADR-0004 §3 (B1…B22, U1…U6) и B5 (16 имён событий).
const base = { nodeId: "n1", surface: "B5/thread.created", available: true, detail: "accepted", probedAt: 1, sdkVersion: null };

const B5_NAMES = [
  "thread.created", "thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived", "thread.deleted",
  "interaction.pending", "message.queued", "message.dispatched", "message.cancelled", "turn.failed",
  "experimental_thread.parentChanged", "experimental_thread.read", "experimental_thread.events", "experimental_thread.settled",
];

describe("CapabilityRowSchema (C-PORTS-1 1.4)", () => {
  it("принимает строку B5/<имя события>", () => {
    expect(CapabilityRowSchema.parse(base)).toEqual(base);
  });
  it("перечень detail закрыт восемью кодами data-schema.md §7", () => {
    expect([...CAPABILITY_DETAIL_CODES]).toEqual([
      "found", "found_partial", "absent", "accepted", "host_rejected", "probe_failed", "not_probed", "client_reported",
    ]);
  });
  it("принимает все 16 имён B5, все B1…B22 и U1…U6 (включая U1a)", () => {
    for (const n of B5_NAMES) expect(CapabilityRowSchema.safeParse({ ...base, surface: `B5/${n}` }).success).toBe(true);
    for (let i = 1; i <= 22; i++) expect(CapabilityRowSchema.safeParse({ ...base, surface: `B${i}`, detail: "found" }).success).toBe(true);
    for (const u of ["U1", "U1a", "U2", "U3", "U4", "U5", "U6"]) expect(CapabilityRowSchema.safeParse({ ...base, surface: u, detail: "client_reported" }).success).toBe(true);
  });
  it("отвергает чужие поверхности", () => {
    for (const surface of ["B5/", "B5/ ", "B5thread.created", "B5/thread.unknown", "B5/thread.created/x", "X9", "B23", "B0", "U7", "b1", ""]) {
      expect(CapabilityRowSchema.safeParse({ ...base, surface }).success, surface).toBe(false);
    }
  });
  it("отвергает detail вне закрытого перечня", () => {
    for (const detail of ["S3CR3T host text", "", "x", "Accepted"]) expect(CapabilityRowSchema.safeParse({ ...base, detail }).success, detail).toBe(false);
  });
  it("available: булево, 0/1 (столбец INTEGER) и null; probedAt — неотрицательное целое; sdkVersion — непустая строка или null; лишние поля отвергаются", () => {
    expect(CapabilityRowSchema.safeParse({ ...base, available: null, detail: "not_probed" }).success).toBe(true);
    expect(CapabilityRowSchema.parse({ ...base, available: 1 }).available).toBe(true);
    expect(CapabilityRowSchema.parse({ ...base, available: 0, detail: "host_rejected" }).available).toBe(false);
    expect(CapabilityRowSchema.parse(CapabilityRowSchema.parse({ ...base, available: 1 }))).toEqual({ ...base, available: true });
    expect(CapabilityRowSchema.safeParse({ ...base, available: 2 }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, available: "1" }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, probedAt: -1 }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, probedAt: 1.5 }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, sdkVersion: "" }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, sdkVersion: "0.6.255" }).success).toBe(true);
    expect(CapabilityRowSchema.safeParse({ ...base, nodeId: "" }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});
