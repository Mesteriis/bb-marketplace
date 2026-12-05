// The series' own counter under seeded operations through the plugin's RPC (K1c): issues, voids, rectifications on a
// part, carried-over invoices added to the archive, the archive moved to another contract and back. After every
// sequence: each series and year runs from the confirmed start without gaps and without duplicates.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { legacyArchive, seedInvoices } from "../settlements/legacy-seed.ts";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test("фаззинг серии: номера каждой серии подряд, без пропусков и дублей — после каждой последовательности, с переносами архива", { timeout: 600_000 }, async t => {
  let issued = 0;
  for (let seed = 1; seed <= 12; seed++) await t.test(`seed ${seed}`, async st => {
    const next = random(seed);
    const stand = await settlementStand(st, [], "2026-12-21T10:00:00Z");
    const { call, bb, account } = stand;
    const db = bb.storage.database() as unknown as ImportDatabase;
    const contract = (id: string, archive: boolean) => call("registry.update", { kind: "contract", id, clientId: "client",
      reference: id, conversion: { kind: "none" }, ...archive ? { importedArchive: legacyArchive } : {} });
    await call("registry.add", { kind: "contract", id: "deal2", clientId: "client", reference: "deal2", conversion: { kind: "none" } });
    await contract("deal", true);
    // Carried over: № 1, 2 and 4; the export brings the missing № 3 later (historical numbers only, below the start).
    seedInvoices(db, "deal", account, "mactower", { issued: [], imported: [1, 2, 4].map(number => ({ number, period: `2026-0${number}`, minor: "10000" })),
      payments: [] });
    await stand.startSeries();
    let imports = 3;
    let day = 1;
    let holder = "deal";
    const voidable: string[] = [];
    for (let step = 0; step < 12; step++) {
      const kind = ["issue", "issue", "issue", "void", "rectify", "import", "move"][Math.floor(next() * 7)];
      if (kind === "issue") {
        day = Math.min(20, day + 1 + Math.floor(next() * 2));
        const invoice = await stand.issue(`2026-12-${String(day).padStart(2, "0")}`, [{ description: "Работы", minor: "50000" }]);
        voidable.push(invoice.id);
        issued++;
      } else if ((kind === "void" || kind === "rectify") && voidable.length) {
        const id = voidable.splice(Math.floor(next() * voidable.length), 1)[0].slice("manual:".length);
        if (kind === "void") {
          const input = { id, on: "2026-12-21", reason: "Проба" };
          await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewVoid", input)).token });
        } else {
          const input = { id, on: "2026-12-21", reason: "Проба", lines: [{ index: 0, minor: "-10000" }] };
          await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
        }
      } else if (kind === "import" && imports === 3) {
        db.exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, ${imports++}, '2026-03', 'EUR', '10000', X'7B7D', 'x', X'25', 'y')`);
      } else if (kind === "move") {
        await contract(holder, false);
        holder = holder === "deal" ? "deal2" : "deal";
        await contract(holder, true);
      }
    }
    // Each series and year: Ledger's numbers run from the confirmed start (2) without gaps or duplicates.
    const numbers = db.prepare("SELECT json_extract(body, '$.number.n') AS n FROM ledger_invoices WHERE state='issued' ORDER BY n").all()
      .map(row => Number(row.n));
    assert.deepEqual(numbers, numbers.map((_, index) => index + 5), `seed ${seed}: ${numbers}`);
    // No conflict of numbers involves an invoice the series numbered.
    const series = new Set((await call("invoices.list", {})).filter((row: any) => row.source === "manual" && row.reference).map((row: any) => row.id));
    assert.deepEqual((await call("settlements.check")).conflicts.filter((row: any) => series.has(row.ledger.id)), [], `seed ${seed}: conflicts`);
    const rectifying = db.prepare(`SELECT json_extract(body, '$.number.n') AS n FROM ledger_invoice_voids UNION ALL
      SELECT json_extract(body, '$.number.n') FROM ledger_invoice_rectifications ORDER BY 1`).all().map(row => Number(row.n));
    assert.deepEqual(rectifying, rectifying.map((_, index) => index + 1), `seed ${seed}: R ${rectifying}`);
  });
  assert.ok(issued > 30, `выпущено ${issued}`);
});
