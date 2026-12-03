import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { parseBbvaWorkbook } from "../../src/adapters/bb/accounts/bbva-xlsx.ts";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { writeZip } from "../../src/adapters/bb/export/zip.ts";
import { bbvaRows, bbvaWorkbook } from "./bbva-fixture.ts";

test("BBVA XLSX: три операции, id по прежнему правилу, карта в описании скрыта", () => {
  const statement = parseBbvaWorkbook("bbva-autonomo", bbvaWorkbook());
  // The identifiers were computed once with the earlier Python rule (sha256 of json.dumps, first 32 hex digits).
  assert.deepEqual(statement.operations, [
    { account: "bbva-autonomo", id: "bbva-51de588d83f0660a1a8d69923b9fc8dc", date: "2026-08-13", minor: "-1250", currency: "EUR",
      description: "Pago con tarjeta · Café Síntesis · Tarjeta •• 1111" },
    { account: "bbva-autonomo", id: "bbva-c794036d60361208c458560c97f97573", date: "2026-08-14", minor: "200000", currency: "EUR",
      description: "Transferencia recibida · Cliente Sintético SL" },
    { account: "bbva-autonomo", id: "bbva-69fb224610253e389a3324bfc37b0533", date: "2026-08-15", minor: "-310", currency: "EUR",
      description: "Comisión" },
  ]);
  assert.deepEqual(statement.balances, [{ currency: "EUR", product: "", on: "2026-08-15", minor: "323140" }]);
});

test("BBVA XLSX: без строки заголовков — отказ", () => {
  const bytes = bbvaWorkbook([bbvaRows[1]]);
  assert.throws(() => parseBbvaWorkbook("bbva", bytes), /заголовк/u);
});

test("zip: распакованный объём ограничен", () => {
  const huge = deflateRawSync(Buffer.alloc(2 * 1024 * 1024));
  const name = Buffer.from("xl/worksheets/sheet1.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(huge.length, 18);
  local.writeUInt32LE(2 * 1024 * 1024, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(huge.length, 20);
  central.writeUInt32LE(2 * 1024 * 1024, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + huge.length, 16);
  const zip = Buffer.concat([local, name, huge, central, name, end]);
  assert.equal(readZip(zip, { maxEntryBytes: 4 * 1024 * 1024 }).get("xl/worksheets/sheet1.xml")?.length, 2 * 1024 * 1024);
  assert.throws(() => readZip(zip, { maxEntryBytes: 1024 * 1024 }), /превышает/u);
});

const titles = ["F.Valor", "Fecha", "Concepto", "Movimiento", "Importe", "Divisa", "Disponible", "Divisa", "Observaciones"];

test("BBVA XLSX: выписка одного дня — остаток самой новой (верхней) строки; управляющие символы срезаются как в Python", () => {
  const statement = parseBbvaWorkbook("bbva", bbvaWorkbook([titles,
    ["01/09/2026", "02/09/2026", "Pago con tarjeta\x1f", "\x85Café", -1, "EUR", 98, "EUR", null],
    ["01/09/2026", "02/09/2026", "Transferencia", "Otra", -1, "EUR", 99, "EUR", null],
  ]));
  // Identifiers computed once with the earlier Python rule; str.strip() removes \x1f and \x85.
  assert.deepEqual(statement.operations.map(row => [row.id, row.description]), [
    ["bbva-e6b87a515831bf8809e1cc98bfd99344", "Pago con tarjeta · Café"],
    ["bbva-e60be7a75e475fc505aabb107d0a8333", "Transferencia · Otra"],
  ]);
  assert.deepEqual(statement.balances, [{ currency: "EUR", product: "", on: "2026-09-02", minor: "9800" }]);
});

test("BBVA XLSX: 80 000 незакрытых <row> отклоняются быстро", () => {
  const text = (value: string) => new TextEncoder().encode(value);
  const zip = writeZip([{ path: "xl/worksheets/sheet1.xml",
    bytes: text(`<worksheet><sheetData>${"<row r=\"1\">".repeat(80_000)}</sheetData></worksheet>`) }]);
  const started = performance.now();
  assert.throws(() => parseBbvaWorkbook("bbva", zip), /повреждён|не закрыт/u);
  assert.ok(performance.now() - started < 500, `разбор занял ${Math.round(performance.now() - started)} мс`);
});
