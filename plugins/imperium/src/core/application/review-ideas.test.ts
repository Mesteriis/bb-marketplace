import { expect, it } from "vitest";
import { finding } from "../../../tests/support/introduction-review-fixture.ts";
import { planBacklog } from "./review-ideas.ts";

it("отбирает 40 отдельных, учитывает пожелания, группирует остаток и мелочи", () => {
  const findings = [
    ...Array.from({ length: 41 }, (_, i) => finding("m" + i)),
    { ...finding("wish"), blocksWish: 2, severity: "low" as const, part: "b" },
    { ...finding("low-a"), severity: "low" as const },
    { ...finding("h"), severity: "high" as const },
    finding("unknown"), finding("refuted"), finding("missing"),
  ];
  const verdicts = findings.slice(0, 44).map(({ id }) => ({ id, result: "confirmed" as const, reason: "В коде" }));
  const plan = planBacklog(findings, [...verdicts, { id: "unknown", result: "unknown", reason: "Нет данных" },
    { id: "refuted", result: "refuted", reason: "Нет ошибки" }], new Set(["m1"]));
  expect(plan.separate.map(item => item.id)).toEqual([
    "h", "m0", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16", "m17", "m18", "m19",
    "m20", "m21", "m22", "m23", "m24", "m25", "m26", "m27", "m28", "m29", "m30", "m31", "m32", "m33", "m34", "m35", "m36", "m37", "m38", "m39",
  ]);
  expect(plan.rest.map(item => item.id)).toEqual(["m40"]);
  expect(plan.minor.map(item => [item.part, item.findings.map(f => f.id)])).toEqual([["b", ["wish"]], ["a", ["low-a"]]]);
});
