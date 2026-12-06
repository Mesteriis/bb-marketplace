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

test("Santander XLSX: идентификаторы операций прежнего синтетического файла не меняются (R3)", () => {
  assert.deepEqual(parseSantanderWorkbook("santander", santanderWorkbook()).operations.map(row => row.id), [
    "santander-a450b0355fabfc493d01d28625c0eed4", "santander-0f3b8d3a207c83078f6b76ada2882117", "santander-35b5a848183a49d2b4252150d77e6ebf",
    "santander-c7dfc7115545ed126c745bb1465bfc14", "santander-21e1fca390c6e9f5cbe6aec59d7f0cc8",
  ]);
});

test("Santander XLSX: номер карты скрыт во всех формах после TARJETA/TARJ и в 13–19 цифрах подряд; «:*NNNN» и «STORE*1234567» вне карты остаются", () => {
  const rows: SantanderRow[] = [
    ["07/12/2026", "07/12/2026", "COMPRA EN STORE*1234567 , TARJETA 4111111111111111 , COMISION 0,00", "−20,00", "50,00", "EUR"],
    ["06/12/2026", "06/12/2026", "COMPRA EN SHOP*7654321, TARJETA *9876543", "−10,00", "70,00", "EUR"],
    ["05/12/2026", "05/12/2026", "PAGO MOVIL EN KIOSK*2345678, TARJ. :*111111", "−10,00", "80,00", "EUR"],
    ["04/12/2026", "04/12/2026", "PAGO TARJ COMERCIO *693836", "−10,00", "90,00", "EUR"],
    ["03/12/2026", "03/12/2026", "COMPRA TARJETA 4111 1111 1111 1111, REF:*99887766", "−10,00", "100,00", "EUR"],
    ["02/12/2026", "02/12/2026", "TRANSFERENCIA REF:*99887766 CUENTA 4111111111111111", "−10,00", "110,00", "EUR"],
    ["01/12/2026", "01/12/2026", "TRANSFERENCIA DE PERSONA SINTETICA", "120,00", "120,00", "EUR"],
  ];
  const statement = parseSantanderWorkbook("santander", santanderWorkbook({ rows, balance: "50,00 EUR" }));
  assert.deepEqual(statement.operations.map(row => row.description), [
    "COMPRA EN STORE*1234567 , TARJETA •• 1111 , COMISION 0,00",
    "COMPRA EN SHOP*7654321, TARJETA •• 6543",
    "PAGO MOVIL EN KIOSK*2345678, TARJ. :•• 1111",
    "PAGO TARJ COMERCIO •• 3836",
    "COMPRA TARJETA •• 1111, REF:*99887766",
    "TRANSFERENCIA REF:*99887766 CUENTA •• 1111",
    "TRANSFERENCIA DE PERSONA SINTETICA",
  ]);
  // The identity reads the bank's own text: the masking never changes it.
  assert.deepEqual(parseSantanderWorkbook("santander", santanderWorkbook()).operations.map(row => row.description).slice(2, 4), [
    "PAGO MOVIL EN CAFE SINTETICO, TARJ. :•• 1111", "COMPRA TIENDA SINTETICA, TARJETA •• 1111 , COMISION 0,00"]);
});

test("Santander XLSX: в отказе по сумме и дате ячейка усечена до 40 знаков, длинные цифры скрыты", () => {
  const amountRows = santanderRows.map(row => [...row] as SantanderRow);
  amountRows[0][3] = `ABC 4111111111111111 ${"Z".repeat(60)}`;
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows: amountRows })),
    { message: `Некорректная сумма в строке 8: «ABC •• 1111 ${"Z".repeat(28)}…».` });
  const dateRows = santanderRows.map(row => [...row] as SantanderRow);
  dateRows[1][0] = "4111 1111 1111 1111";
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows: dateRows })),
    { message: "Некорректная дата в строке 9: «•• 1111»." });
});

test("Santander XLSX: дата строго дд/мм/гггг — «01/12/20269» отклоняется с номером строки", () => {
  const rows = santanderRows.map(row => [...row] as SantanderRow);
  rows[4][0] = "01/12/20269";
  assert.throws(() => parseSantanderWorkbook("santander", santanderWorkbook({ rows })),
    { message: "Некорректная дата в строке 12: «01/12/20269»." });
});
