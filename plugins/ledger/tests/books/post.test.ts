// K2a: posting the books — entries are only added; a changed document is a reversing entry and a new one (AEAT «por
// sustitución»); posting again adds nothing; a document is in one period of each book. Literals; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBooks } from "../../src/core/books/check.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { postBooks } from "../../src/core/books/post.ts";

const sale = (base: string, quota: string, quarter = 4): BookLine => ({ book: "issued", document: "sale:inv-1", number: "DEAL/2026/1", title: "Cliente Síntesis",
  counterparty: { name: "Cliente Síntesis", taxId: "B00000000" }, operationOn: "2026-12-05", period: { year: 2026, quarter }, currency: "EUR",
  vat: { treatment: "domestic", baseMinor: base, rate: "21", quotaMinor: quota, deductibleMinor: "0", boxes: ["07", "09"] }, irpf: { minor: base, date: "2026-12-05" } });

test("K2a: счёт 6 400,00 → проведён одной записью; повтор ничего не добавляет; изменение до 6 354,68 — сторно и новая запись; исчез — сторно", () => {
  const first = postBooks([sale("640000", "134400")], [], "2026-12-06");
  assert.deepEqual(first.map(row => [row.seq, row.document, row.vat?.baseMinor, row.reverses]), [[1, "sale:inv-1", "640000", null]]);
  assert.deepEqual(postBooks([sale("640000", "134400")], first, "2026-12-07"), []);
  const changed = postBooks([sale("635468", "133448")], first, "2027-01-10");
  assert.deepEqual(changed.map(row => [row.seq, row.vat?.baseMinor, row.vat?.quotaMinor, row.irpf?.minor, row.reverses, row.recordedOn]),
    [[2, "-640000", "-134400", "-640000", first[0].seq, "2027-01-10"], [3, "635468", "133448", "635468", null, "2027-01-10"]]);
  const all = [...first, ...changed];
  assert.deepEqual(checkBooks(all, [sale("635468", "133448")]), { ok: true, problems: [], pending: [] });
  const gone = postBooks([], all, "2027-02-01");
  assert.deepEqual(gone.map(row => [row.seq, row.vat?.baseMinor, row.reverses]), [[4, "-635468", changed[1].seq]]);
  assert.deepEqual(checkBooks([...all, ...gone], []), { ok: true, problems: [], pending: [] });
});

test("K2a: документ переехал в другой период (подача записана без него) — сторно в прежнем периоде, запись в новом; остаток — в одном периоде", () => {
  const first = postBooks([sale("640000", "134400", 4)], [], "2026-12-06");
  const moved = postBooks([sale("640000", "134400", 1)], first, "2027-01-25");
  assert.deepEqual(moved.map(row => [row.period.quarter, row.vat?.baseMinor]), [[4, "-640000"], [1, "640000"]]);
  assert.deepEqual(checkBooks([...first, ...moved], [sale("640000", "134400", 1)]).ok, true);
});

test("K2a, проверка 1: страж — ошибки (двойная запись, повреждённая) отдельно от ждущего «Провести» (не проведён, изменён, исчез)", () => {
  const first = postBooks([sale("640000", "134400")], [], "2026-12-06");
  const twice = [...first, { ...first[0], seq: 2 }];
  assert.deepEqual(checkBooks(twice, [sale("640000", "134400")]), { ok: false, problems: ["Документ sale:inv-1 в книге «Счета выставленные и доходы»: две действующие записи."],
    pending: ["Документ sale:inv-1 в книге «Счета выставленные и доходы»: записано база 12 800,00 €, IVA 2 688,00 €, IRPF 12 800,00 €, сейчас база 6 400,00 €, IVA 1 344,00 €, IRPF 6 400,00 € — ждёт «Провести»."] });
  assert.deepEqual(checkBooks([], [sale("640000", "134400")]), { ok: true, problems: [], pending: ["Документ sale:inv-1 в книге «Счета выставленные и доходы»: не проведён."] });
  assert.deepEqual(checkBooks(first, []), { ok: true, problems: [], pending: ["Документ sale:inv-1 в книге «Счета выставленные и доходы»: в источнике его больше нет — «Провести» сторнирует запись."] });
  assert.deepEqual(checkBooks(first, [sale("640000", "134400")], [2]).problems, ["Запись № 2 повреждена: не читается как запись книги — восстановите книгу из копии."]);
  // The next number is after the highest taken, a damaged row's included: no UNIQUE failure.
  assert.deepEqual(postBooks([sale("640000", "134400"), { ...sale("100000", "21000"), document: "sale:inv-2" }], first, "2026-12-07", 2).map(row => row.seq), [3]);
});

test("K2a, проверка 1, 9: покупка 200,00/42,00 поданного IV исправлена на 300,00/63,00 — запись по разнице +100,00/+21,00 в IV, поданная запись стоит", () => {
  const purchase = (base: string, vat: string): BookLine => ({ book: "received", document: "purchase:p1", number: "ST-1", title: "Synthtools SL", counterparty: null,
    operationOn: "2026-12-11", period: { year: 2026, quarter: 4 }, currency: "EUR", filed: true,
    vat: { treatment: "es_vat", baseMinor: base, rate: "21", quotaMinor: "0", deductibleMinor: vat, boxes: ["28", "29"] }, irpf: { minor: base, date: "2026-12-11" } });
  const first = postBooks([purchase("20000", "4200")], [], "2026-12-12");
  const changed = postBooks([purchase("30000", "6300")], first, "2027-01-28");
  assert.deepEqual(changed.map(row => [row.seq, row.period.quarter, row.vat?.baseMinor, row.vat?.deductibleMinor, row.irpf?.minor, row.reverses, row.difference ?? null,
    row.vat?.amends ?? null]), [[2, 4, "10000", "2100", "10000", null, true, { year: 2026, quarter: 4 }]]);
  assert.deepEqual(postBooks([purchase("30000", "6300")], [...first, ...changed], "2027-01-29"), []);
  assert.deepEqual(checkBooks([...first, ...changed], [purchase("30000", "6300")]), { ok: true, problems: [], pending: [] });
});

test("K2a: запись в другой валюте без суммы в EUR — «вне книги: нет курса», без сумм; не складывается с EUR", () => {
  const rub: BookLine = { ...sale("0", "0"), document: "sale:inv-rub", currency: "RUB", vat: null, irpf: null, outside: "no_rate" };
  const posted = postBooks([sale("640000", "134400"), rub], [], "2026-12-06");
  assert.deepEqual(posted.map(row => [row.document, row.currency, row.outside ?? null, row.vat?.baseMinor ?? null]),
    [["sale:inv-1", "EUR", null, "640000"], ["sale:inv-rub", "RUB", "no_rate", null]]);
});
