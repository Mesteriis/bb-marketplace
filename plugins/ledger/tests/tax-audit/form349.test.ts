// Tax audit (349, «группировка по имени»): one line per NIF-IVA and key, whatever the spelling of the name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { form349Of } from "../../src/core/spain-tax/form349.ts";
import type { VatRow } from "../../src/core/spain-tax/contract.ts";

const row = (id: string, title: string, vatNumber: string | null): VatRow => ({ kind: "sale", id, account: null, date: "2026-11-10", title, key: "de",
  treatment: "eu_b2b", basis: "none", expense: null, reference: id, baseMinor: "10000", outputMinor: "0", deductibleMinor: "0", boxes: ["59"],
  country: "DE", vatNumber, note: null });

test("два счёта по 100 € одного NIF-IVA, имена Muster GmbH / Muster GMBH — одна строка S 200 €, расхождение имён в заметке", () => {
  const form = form349Of([row("1", "Muster GmbH", "DE123456789"), row("2", "Muster GMBH", "DE123456789")]);
  assert.deepEqual(form.rows, [{ key: "S", country: "DE", vatNumber: "DE123456789", name: "Muster GmbH", baseMinor: "20000" }]);
  assert.ok(form.notes.some(note => /DE123456789.*«Muster GmbH», «Muster GMBH»/u.test(note)));
});

test("без NIF-IVA строки по-прежнему различаются по имени", () => {
  assert.equal(form349Of([row("1", "Muster GmbH", null), row("2", "Andere GmbH", null)]).rows.length, 2);
});
