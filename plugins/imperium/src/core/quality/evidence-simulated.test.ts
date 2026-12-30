// P7-05: имитация не закрывает обязательство вида «К/С» (A55–A84); запись отклоняется на acceptance.
import { describe, expect, it } from "vitest";
import { validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { validateEvidence } from "./evidence.ts";
import { checkSimulation } from "./simulated-flag.ts";

const ev = (simulated: boolean) => {
  const r = validateEvidence(validEvidenceInput({ simulated }));
  if (!r.ok) throw new Error("fixture invalid");
  return r.value;
};

describe("checkSimulation", () => {
  it("имитация на acceptance отклонена для К и С", () => {
    for (const kind of ["К", "С"] as const) {
      expect(checkSimulation(ev(true), kind, "acceptance")).toMatchObject({ ok: false, error: { code: "simulated_evidence_denied" } });
    }
  });

  it("имитация для вида М допустима на acceptance", () => {
    expect(checkSimulation(ev(true), "М", "acceptance").ok).toBe(true);
  });

  it("живой запуск закрывает К и С", () => {
    expect(checkSimulation(ev(false), "К", "acceptance").ok).toBe(true);
    expect(checkSimulation(ev(false), "С", "acceptance").ok).toBe(true);
  });

  it("на этапе записи имитация сохраняется с пометкой, отказ только на acceptance", () => {
    expect(checkSimulation(ev(true), "К", "record").ok).toBe(true);
  });

  it("Р и неизвестный вид: имитация на acceptance отклонена (fail-closed)", () => {
    expect(checkSimulation(ev(true), "Р", "acceptance")).toMatchObject({ ok: false, error: { code: "simulated_evidence_denied" } });
    expect(checkSimulation(ev(true), "?" as never, "acceptance")).toMatchObject({ ok: false, error: { code: "simulated_evidence_denied" } });
  });

  it("сообщение отказа — по-русски", () => {
    const r = checkSimulation(ev(true), "С", "acceptance");
    expect(r).toMatchObject({ ok: false, error: { message: "Имитация не закрывает обязательство вида «С»: нужен живой запуск." } });
  });
});

describe("таблица допустимости имитации", () => {
  it("на acceptance допустима имитация только вида М; закрыть критерий имитацией нельзя (см. criteria-proof.test.ts)", () => {
    expect(checkSimulation(ev(true), "М", "acceptance").ok).toBe(true);
    for (const kind of ["К", "С", "Р"] as const) expect(checkSimulation(ev(true), kind, "acceptance").ok).toBe(false);
  });
});
