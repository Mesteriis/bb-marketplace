// Review of slice A, finding 1 (probe r9b): the 303 of the IV quarter entered the archive before the result of the III was
// recorded. IV is filed: its figures stay as fixed (casilla 110 = 0), but its note no longer says the III result «не
// внесён» — it says the result came after the composition was fixed, what it gives now, and that the owner decides.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor;

test("декларация IV в архиве раньше результата III (−500 €): IV не меняется (110 = 0), заметка — результат III внесён после фиксации", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-10T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  for (const [id, code, on] of [["3t", "3T", "2026-10-20"], ["4t", "4T", "2027-01-25"]]) {
    await call("taxArchive.add", { kind: "period", id: `per-${id}`, taxpayerId: "tp", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `doc-${id}`, periodId: `per-${id}`, name: "303.pdf", contentType: "application/pdf", issuedOn: on,
      contentBase64: Buffer.from("%PDF").toString("base64") });
    await call("taxArchive.add", { kind: "declaration", id: `dec-${id}`, periodId: `per-${id}`, documentId: `doc-${id}`, model: "303", formVersion: "2026",
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
  const before = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  await call("spainTax.recordFiled", { declarationId: "dec-3t", resultMinor: "-50000", pendingMinor: "0" });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  // The filed IV: every box as fixed.
  assert.deepEqual(q4.boxes, before.boxes);
  assert.equal(box(q4, "110"), "0");
  assert.equal(q4.carry.inMinor, "0");
  assert.equal(q4.carry.note, "В зафиксированном составе перенос 0,00 €: результат поданной 303 за III квартал 2026 внесён после фиксации. "
    + "По внесённому результату — 500,00 € (Из поданной 303 за III квартал 2026: −500,00 € a compensar.) В поданной форме — то, что в ней указано: "
    + "сверьте; поправка следующим периодом или complementaria — решение владельца, Ledger ничего не применяет сам.");
  assert.equal(q4.issues.includes("Перенос из прошлого квартала неизвестен: внесите результат поданной 303."), false);
  assert.ok(q4.issues.includes("IV квартал 2026: перенос из III квартала 2026 в зафиксированном составе 0,00 €, по внесённому результату 500,00 € — сверьте с поданной формой."));
});

test("обычный порядок (результат III, затем декларация IV): перенос 500 € как раньше, без заметки о позднем результате", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-10T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  const add = async (id: string, code: string, on: string) => {
    await call("taxArchive.add", { kind: "period", id: `per-${id}`, taxpayerId: "tp", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `doc-${id}`, periodId: `per-${id}`, name: "303.pdf", contentType: "application/pdf", issuedOn: on,
      contentBase64: Buffer.from("%PDF").toString("base64") });
    await call("taxArchive.add", { kind: "declaration", id: `dec-${id}`, periodId: `per-${id}`, documentId: `doc-${id}`, model: "303", formVersion: "2026",
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  };
  await add("3t", "3T", "2026-10-20");
  await call("spainTax.recordFiled", { declarationId: "dec-3t", resultMinor: "-50000", pendingMinor: "0", outcome: "compensate" });
  await add("4t", "4T", "2027-01-25");
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q4, "110"), q4.carry.note], ["50000", "Из поданной 303 за III квартал 2026: −500,00 € a compensar."]);
  assert.equal(q4.issues.some((issue: string) => issue.includes("в зафиксированном составе")), false);
});

// Review after 4e9d8002, finding 1: a late result that carries nothing (to pay +100 €) leaves nothing to check — the false
// «перенос неизвестен» goes, the note is the result's own, no «сверьте».
test("декларация IV раньше результата III, результат III к уплате +100 €: «неизвестен» снят, «сверьте» нет, IV не меняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-10T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  for (const [id, code, on] of [["3t", "3T", "2026-10-20"], ["4t", "4T", "2027-01-25"]]) {
    await call("taxArchive.add", { kind: "period", id: `per-${id}`, taxpayerId: "tp", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `doc-${id}`, periodId: `per-${id}`, name: "303.pdf", contentType: "application/pdf", issuedOn: on,
      contentBase64: Buffer.from("%PDF").toString("base64") });
    await call("taxArchive.add", { kind: "declaration", id: `dec-${id}`, periodId: `per-${id}`, documentId: `doc-${id}`, model: "303", formVersion: "2026",
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
  const before = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  await call("spainTax.recordFiled", { declarationId: "dec-3t", resultMinor: "10000", pendingMinor: "0" });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(q4.boxes, before.boxes);
  assert.deepEqual(q4.carry, { inMinor: "0", note: "Из поданной 303 за III квартал 2026: результат 100,00 €." });
  assert.equal(q4.issues.includes("Перенос из прошлого квартала неизвестен: внесите результат поданной 303."), false);
  assert.equal(q4.issues.some((issue: string) => /сверьте с поданной формой/u.test(issue) && issue.includes("перенос")), false);
});
