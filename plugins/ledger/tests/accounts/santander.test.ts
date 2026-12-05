import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSantanderWorkbook } from "../../src/adapters/bb/accounts/santander-xlsx.ts";
import { readBankWorkbook } from "../../src/adapters/bb/accounts/xlsx-statement.ts";
import { bbvaWorkbook } from "./bbva-fixture.ts";
import { santanderRows, santanderTitles, santanderWorkbook, type SantanderRow } from "./santander-fixture.ts";

const describe = (statement: ReturnType<typeof parseSantanderWorkbook>) =>
  statement.operations.map(({ id: _, ...row }) => row);

test("Santander XLSX: пять операций, суммы в минорных единицах, карты скрыты, остаток из шапки", () => {
  const statement = parseSantanderWorkbook("santander", santanderWorkbook());
  assert.deepEqual(describe(statement), [
    { account: "santander", date: "2026-12-04", minor: "-2000", currency: "EUR", description: "TRANSACCION CONTACTLESS EN BAR SINTETICO" },
    { account: "santander", date: "2026-12-04", minor: "-2000", currency: "EUR", description: "TRANSACCION CONTACTLESS EN BAR SINTETICO" },
    { account: "santander", date: "2026-12-03", minor: "-1250", currency: "EUR", description: "PAGO MOVIL EN CAFE SINTETICO, TARJ. :•• 1111" },
    { account: "santander", date: "2026-12-02", minor: "-123456", currency: "EUR",
      description: "COMPRA TIENDA SINTETICA, TARJETA •• 1111 , COMISION 0,00" },
    { account: "santander", date: "2026-12-01", minor: "10000", currency: "EUR", description: "TRANSFERENCIA INMEDIATA DE PERSONA SINTETICA" },
  ]);
  const ids = statement.operations.map(row => row.id);
  assert.equal(new Set(ids).size, 5);
  for (const id of ids) assert.match(id, /^santander-[0-9a-f]{32}$/u);
  assert.deepEqual(statement.balances, [{ currency: "EUR", product: "", on: "2026-12-05", minor: "81294" }]);
  assert.equal(JSON.stringify(statement).includes("4111111111111111"), false);
  assert.equal(JSON.stringify(statement).includes("ES91"), false);
});

test("Santander XLSX: тот же файл даёт те же идентификаторы; ASCII-минус равен U+2212", () => {
  const first = parseSantanderWorkbook("santander", santanderWorkbook());
  const ascii = santanderRows.map(row => row.map(cell => cell.replace("−", "-")) as SantanderRow);
  const balance = "812,94 EUR";
  assert.deepEqual(parseSantanderWorkbook("santander", santanderWorkbook({ rows: ascii, balance })), first);
  assert.deepEqual(parseSantanderWorkbook("santander", santanderWorkbook()), first);
});

test("Santander XLSX: более длинная выписка сохраняет идентификаторы прежних строк", () => {
  const shorter = parseSantanderWorkbook("santander", santanderWorkbook()).operations.map(row => row.id);
  const longer = parseSantanderWorkbook("santander", santanderWorkbook({
    rows: [
      ["05/12/2026", "05/12/2026", "TRANSACCION CONTACTLESS EN QUIOSCO SINTETICO", "−2,94", "810,00", "EUR"],
      ...santanderRows,
      ["30/11/2026", "30/11/2026", "TRANSFERENCIA INMEDIATA DE OTRA PERSONA", "500,00", "2.000,00", "EUR"],
    ],
    balance: "810,00 EUR",
  })).operations.map(row => row.id);
  assert.equal(longer.length, 7);
  assert.deepEqual(longer.slice(1, 6), shorter);
});

test("Santander XLSX: разрыв цепочки остатков — отказ с номером строки", () => {
  const rows = santanderRows.map(row => [...row] as SantanderRow);
  rows[1][4] = "832,95";
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows })),
    { message: "Выписка Santander неполная или повреждена: в строке 9 остаток 832,95 EUR не равен остатку предыдущей операции 852,94 EUR плюс сумма −20,00 EUR." });
});

test("Santander XLSX: остаток в шапке не равен остатку последней операции — отказ", () => {
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ balance: "900,00 EUR" })),
    { message: "Остаток в шапке выписки Santander (900,00 EUR) не совпадает с остатком после последней операции (812,94 EUR)." });
});

test("Santander XLSX: IBAN не совпал с реквизитами счёта — отказ без полного номера", () => {
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook(), { iban: "ES7921000813610123456789" }),
    { message: "Выписка от другого счёта: IBAN в файле оканчивается на 1332, у счёта — на 6789." });
  assert.equal(parseSantanderWorkbook("santander", santanderWorkbook(), { iban: "ES9121000418450200051332" }).operations.length, 5);
});

test("Santander XLSX: пустая выписка, другая валюта, нет заголовков — понятные отказы", () => {
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows: [] })),
    { message: "В выписке Santander нет операций." });
  const usd = santanderRows.map(row => [...row.slice(0, 5), "USD"] as SantanderRow);
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows: usd })),
    { message: "В строке 8 валюта USD, а остаток выписки в EUR: в одной выписке Santander одна валюта." });
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ titles: ["Fecha", "Concepto"] })),
    { message: "Это не выписка Santander: не найдена строка заголовков «Fecha operación, Fecha valor, Concepto, Importe, Saldo, Divisa»." });
});

test("XLSX: формат определяется по заголовкам; явный формат другого банка — отказ", () => {
  assert.equal(readBankWorkbook("a", bbvaWorkbook(), "xlsx").format, "bbva-xlsx");
  assert.equal(readBankWorkbook("a", santanderWorkbook(), "xlsx").format, "santander-xlsx");
  assert.equal(readBankWorkbook("a", santanderWorkbook(), "xlsx").statement.operations.length, 5);
  assert.equal(readBankWorkbook("a", bbvaWorkbook(), "bbva-xlsx").statement.operations.length, 3);
  assert.throws(() => readBankWorkbook("a", santanderWorkbook(), "bbva-xlsx"),
    { message: "Это выписка Santander, а выбран формат BBVA XLSX." });
  assert.throws(() => readBankWorkbook("a", santanderWorkbook({ titles: santanderTitles.slice(0, 3) }), "xlsx"),
    { message: "На первом листе файла нет строки заголовков выписки BBVA («F.Valor, Fecha, Concepto…») или Santander («Fecha operación, Fecha valor, Concepto…»)." });
});
