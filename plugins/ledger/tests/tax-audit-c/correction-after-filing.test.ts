// Tax audit of 10.12.2026, item 9: a discount granted after the 303 of the invoice's quarter was filed is a modification of
// the base (art. 80.Dos LIVA) declared in the period it is granted, in boxes 14/15 with its sign — not in 07/09 (AEAT,
// instrucciones 303 2026: «Modificación de bases y cuotas: se hará constar con el signo que corresponda la modificación de
// bases imponibles y cuotas … de operaciones en las que concurra cualquiera de las causas previstas en el artículo 80»).
// The IVA falls by 21 € either way. Path: issue, the filed 303 recorded, the rectifying invoice issued.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordFiling, rectify } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

const box = (view: any, id: string) => view.boxes.find((row: any) => row.box === id)?.minor ?? null;

test("п. 9: счёт III квартала 1 000 € + 210 € IVA, 303 подана, скидка 100 € + 21 € в октябре — IV квартал: поля 14/15 = −100/−21, 07/09 = 0", async t => {
  const stand = await settlementStand(t, [], "2026-09-20T10:00:00Z");
  const { call } = stand;
  for (const row of [
    { kind: "client", id: "es", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxId: "B00000000", taxKind: "es_business",
      address: "Calle Cliente 2, 46002 València" },
    { kind: "contract", id: "esdeal", clientId: "es", reference: "Contrato", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "es", contractId: "esdeal", contour: "autonomo", currency: "EUR", accountId: (await call("accounts.list")).accounts[0].id });
  const series = { contractId: "esdeal", code: "ESD" };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const invoice = await stand.issue("2026-09-15", [{ description: "Consultoría", minor: "100000" }], { clientId: "es", contractId: "esdeal" });
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(["07", "09"].map(id => box(third, id)), ["100000", "21000"]);
  await stand.travel("2026-10-15");
  await recordFiling(call, "303", 2026, 3, "2026-10-15");
  await stand.travel("2026-10-20");
  await rectify(stand as never, invoice.id, "2026-10-20", "-10000");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["07", "09", "14", "15", "27", "46"].map(id => [id, box(fourth, id)]),
    [["07", "0"], ["09", "0"], ["14", "-10000"], ["15", "-2100"], ["27", "-2100"], ["46", "-2100"]]);
  // The filed quarter keeps what it was filed with.
  const filed = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(["07", "09"].map(id => box(filed, id)), ["100000", "21000"]);
});
