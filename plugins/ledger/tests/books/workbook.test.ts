// Review 2 of K2a, 7: the export against LSI.xlsx's own notes — «Número Recepción» a number, the SF entries numbered apart
// (note 37, row 48: «SF-1» there is the pair type – number); «Fecha Recepción» always filled, the day the invoice was
// received (note 19, row 30); a collection's line repeats its invoice's data, the IVA period among them (note 7, row 18;
// note 11, row 22). Synthetic entries; literals of the reviewer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { workbookRows } from "../../src/adapters/bb/accounts/xlsx-reader.ts";
import { booksWorkbook } from "../../src/adapters/bb/books/workbook.ts";
import type { BookEntry } from "../../src/core/books/model.ts";

const GAP = "При доле делового использования испанский счёт показан деловой частью: «Base Imponible», «Cuota IVA Soportado» и «Total Factura» — как «Cuota Deducible» и «Gasto Deducible»; полные суммы такого счёта в запись книги не входят. При обратном начислении (услуги ЕС и третьих стран) база, IVA и итог — полные, деловая часть — только в «Cuota Deducible» и «Gasto Deducible».";
const payer = { taxId: "99999999R", name: "Sintético, Autónomo" };
const base = { counterparty: null, currency: "EUR", recordedOn: "2027-01-28", reverses: null, number: null } as const;
const rowsOf = (file: { contentBase64: string }) => workbookRows(Buffer.from(file.contentBase64, "base64")).slice(10)
  .map(row => Array.from(row, cell => cell === undefined ? null : "text" in cell ? cell.text : Number(cell.number)));
const col = (name: string) => [...name].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

test("проверка 2 K2a, 7: книга полученных — «Número Recepción» числом (счета 1, 2; SF — своя нумерация 1), «Fecha Recepción» — день получения, у SF — день записи", () => {
  const vat = { treatment: "es_vat", baseMinor: "20000", rate: "21", quotaMinor: "4200", deductibleMinor: "4200", boxes: ["28", "29"] };
  const entries: BookEntry[] = [
    { ...base, seq: 1, book: "received", document: "purchase:p1", number: "ST-1", title: "Synthtools SL", operationOn: "2026-11-03", issuedOn: "2026-11-09",
      period: { year: 2026, quarter: 4 }, vat, irpf: { minor: "20000", date: "2026-11-03" } },
    { ...base, seq: 2, book: "received", document: "cost:c1", title: "Cuota de colegio", operationOn: "2026-11-05", period: { year: 2026, quarter: 4 }, vat: null,
      irpf: { minor: "5000", date: "2026-11-05" } },
    { ...base, seq: 3, book: "received", document: "purchase:p2", number: "ST-2", title: "Synthtools SL", operationOn: "2026-12-01",
      period: { year: 2026, quarter: 4 }, vat, irpf: { minor: "20000", date: "2026-12-01" } },
  ];
  const rows = rowsOf(booksWorkbook(2026, "received", entries, payer));
  assert.deepEqual(rows.map(row => [row[col("F")], row[col("I")], row[col("M")], row[col("N")]]), [
    ["F2", "03/11/2026", "09/11/2026", 1],
    ["SF", "05/11/2026", "05/11/2026", 1],
    ["F2", "01/12/2026", "01/12/2026", 2],
  ]);
});

test("проверка 2 K2a, 7: строка поступления повторяет данные счёта — период IVA счёта (IV), а не квартал оплаты (I следующего года нет: оплата 15.12)", () => {
  const entries: BookEntry[] = [
    { ...base, seq: 1, book: "issued", document: "sale:manual:a:0", number: "DEAL/2026/1", title: "Cliente", counterparty: { name: "Cliente sintético", taxId: "B99999999" },
      operationOn: "2026-09-30", period: { year: 2026, quarter: 3 }, invoice: "DEAL/2026/1",
      vat: { treatment: "domestic", baseMinor: "100000", rate: "21", quotaMinor: "21000", deductibleMinor: "0", boxes: ["07", "09"] }, irpf: null },
    { ...base, seq: 2, book: "issued", document: "income:r1", number: "DEAL/2026/1", title: "Cobro · Cliente sintético", counterparty: { name: "Cliente sintético", taxId: "B99999999" },
      operationOn: "2026-12-15", period: { year: 2026, quarter: 4 }, invoice: "DEAL/2026/1", vat: null, amountMinor: "121000",
      irpf: { minor: "100000", date: "2026-12-15" } },
  ];
  const rows = rowsOf(booksWorkbook(2026, "issued", entries, payer));
  assert.deepEqual(rows.map(row => [row[col("A")], row[col("B")], row[col("I")], row[col("H")], row[col("AA")], row[col("AB")]]), [
    ["2026", "3T", "30/09/2026", null, null, null],
    ["2026", "3T", "30/09/2026", "1000,00", "15/12/2026", "1210,00"],
  ]);
});

test("проверка 3 K2a, 3: покупка 121,00 € (100,00 + IVA 21,00) при доле 50 % — Base Imponible 50,00, Cuota IVA Soportado 10,50, Total Factura 60,50, Cuota Deducible 10,50, Gasto 50,00 (деловая часть, как сказано в пробеле)", () => {
  const entries: BookEntry[] = [
    { ...base, seq: 1, book: "received", document: "purchase:p1", number: "ST-1", title: "Synthtools SL", counterparty: { name: "Synthtools SL", taxId: "B99999999" },
      operationOn: "2026-11-03", period: { year: 2026, quarter: 4 },
      vat: { treatment: "es_vat", baseMinor: "5000", rate: "21", quotaMinor: "0", deductibleMinor: "1050", boxes: ["28", "29"] }, irpf: { minor: "5000", date: "2026-11-03" } },
  ];
  const file = booksWorkbook(2026, "received", entries, payer);
  const [row] = rowsOf(file);
  assert.deepEqual([row[col("H")], row[col("Z")], row[col("AA")], row[col("AB")], row[col("AC")], row[col("AD")]], ["50,00", "60,50", "50,00", "21,00", "10,50", "10,50"]);
  assert.ok(file.gaps.includes(GAP), file.gaps.join("\n"));
});

test("проверка 4 K2a, 3: услуга ЕС 50,00 € при доле 50 % (обратное начисление) — база, IVA и итог полные: AA 50,00, AC 10,50, Z 50,00; деловая часть — в вычете 5,25 и расходе 25,00; пробел так и говорит", () => {
  const entries: BookEntry[] = [
    { ...base, seq: 1, book: "received", document: "purchase:eu1", number: "SC-1", title: "Synthcloud Ltd", counterparty: { name: "Synthcloud Ltd", taxId: "IE9999999W" },
      operationOn: "2026-11-20", period: { year: 2026, quarter: 4 },
      vat: { treatment: "eu_services", baseMinor: "5000", rate: "21", quotaMinor: "1050", deductibleMinor: "525", boxes: ["10", "11", "36", "37"] }, irpf: { minor: "2500", date: "2026-11-20" } },
  ];
  const file = booksWorkbook(2026, "received", entries, payer);
  const [row] = rowsOf(file);
  assert.deepEqual([row[col("H")], row[col("Z")], row[col("AA")], row[col("AB")], row[col("AC")], row[col("AD")]], ["25,00", "50,00", "50,00", "21,00", "10,50", "5,25"]);
  assert.ok(file.gaps.includes(GAP), file.gaps.join("\n"));
});
