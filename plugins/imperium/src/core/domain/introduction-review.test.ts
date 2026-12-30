import { expect, it } from "vitest";
import { parseReview, parseRecheck } from "./introduction-review.ts";
import { finding } from "../../../tests/support/introduction-review-fixture.ts";

it("указывает поле неверной находки и не принимает повтор ответа", () => {
  const { part, ...item } = finding("a");
  expect(parseReview({ findings: [{ ...item, severity: "urgent" }] })).toMatchObject({ ok: false, field: "findings.0.severity" });
  expect(parseRecheck({ verdicts: [
    { id: "a", result: "confirmed", reason: "Код подтверждает" },
    { id: "a", result: "refuted", reason: "Код опровергает" },
  ] })).toMatchObject({ ok: false, field: "verdicts.1.id" });
});
