// P3B-06 (7): метка режима в approval, review.verify, acceptance.record; отсутствие метки → invalid_record.
// R01 (ADR-0011 §1а, permissions.md §5в): «с гарантией» — только A2 на экземпляре в режиме Г; приёмка агентом всегда advisory.
import { describe, expect, it } from "vitest";
import { LABELED_RECORDS, requireEnvLabel } from "./labels.ts";

const ADVISORY_P = { env_mode: "P", level: "advisory", label_key: "assurance.level.advisory", guaranteed: false } as const;
const ADVISORY_G = { env_mode: "G", level: "advisory", label_key: "assurance.level.advisory", guaranteed: false } as const;
const SECRET_G = { env_mode: "G", level: "owner_secret", label_key: "assurance.level.owner_secret", guaranteed: true } as const;

describe("requireEnvLabel", () => {
  it("записи, которым нужна метка — литерал", () => {
    expect([...LABELED_RECORDS]).toEqual(["approval", "review.verify", "acceptance.record"]);
  });
  it("approval (доказательство владельца): П → advisory, Г → owner_secret", () => {
    expect(requireEnvLabel("approval", { env_mode: "P" })).toEqual({ ok: true, label: ADVISORY_P });
    expect(requireEnvLabel("approval", { env_mode: "G" })).toEqual({ ok: true, label: SECRET_G });
  });
  it.each(["review.verify", "acceptance.record"] as const)("%s: агент (A1attested, A1claimed, A0) даже в Г — advisory", (kind) => {
    for (const assurance of ["A1attested", "A1claimed", "A0", undefined, "bogus", 2]) {
      expect(requireEnvLabel(kind, { env_mode: "G", assurance })).toEqual({ ok: true, label: ADVISORY_G });
    }
  });
  it.each(["review.verify", "acceptance.record"] as const)("%s: A1 в П — advisory; A2 в П — advisory; A2 в Г — owner_secret", (kind) => {
    expect(requireEnvLabel(kind, { env_mode: "P", assurance: "A1attested" })).toEqual({ ok: true, label: ADVISORY_P });
    expect(requireEnvLabel(kind, { env_mode: "P", assurance: "A2" })).toEqual({ ok: true, label: ADVISORY_P });
    expect(requireEnvLabel(kind, { env_mode: "G", assurance: "A2" })).toEqual({ ok: true, label: SECRET_G });
  });
  it.each(LABELED_RECORDS)("%s без метки, с пустой или чужой меткой → invalid_record", (kind) => {
    for (const rec of [{}, { env_mode: undefined }, { env_mode: null }, { env_mode: "" }, { env_mode: "g" }, { env_mode: "X" }, { env_mode: 1 }]) {
      expect(requireEnvLabel(kind, rec)).toEqual({ ok: false, code: "invalid_record", kind });
    }
  });
});
