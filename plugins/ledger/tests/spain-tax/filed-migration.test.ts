// Review 3 of the K1 audit, 5: quarters filed and fixed by the installed version (b38d3f11) keep their figures — their
// list is the fixed view's, read as it is. The profile and its answers were captured with b38d3f11's code
// (fixtures/filed-b38d3f11.json: 303 I–III filed, II with its result); restored here, the answers match byte for byte.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withoutVatSource } from "../support/vat-source.ts";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/filed-b38d3f11.json", import.meta.url), "utf8")) as { answers: Record<string, string>; snapshot: string };

test("проверка 3, 5: поданные кварталы, зафиксированные установленной версией, — ответы 303 I–IV и сверки побайтно как в b38d3f11", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<unknown>;
  await restore(bb.storage.database() as unknown as ImportDatabase, decode(Buffer.from(fixture.snapshot, "utf8")));
  for (const quarter of [1, 2]) {
    assert.equal(JSON.stringify(withoutVatSource(await call("spainTax.quarter", { year: 2026, quarter }))), fixture.answers[`spainTax.quarter ${quarter}`], `303 ${quarter}`);
  }
  // III, fixed before the result of II was entered: its figures stay byte for byte; the one named change (review of slice A,
  // finding 1) — its carry note and issue no longer say the II result «не внесён», they say it came after the fixing.
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 }) as { carry: { inMinor: string; note: string }; issues: string[] };
  const was = JSON.parse(fixture.answers["spainTax.quarter 3"]) as typeof third;
  assert.deepEqual([was.carry.note, was.issues], ["Перенос неизвестен: результат поданной 303 за II квартал 2026 не внесён.",
    ["Перенос из прошлого квартала неизвестен: внесите результат поданной 303."]]);
  assert.deepEqual(third.carry, { inMinor: "0", note: "В зафиксированном составе перенос 0,00 €: результат поданной 303 за II квартал 2026 внесён после фиксации. "
    + "По внесённому результату — 42,00 € (Из поданной 303 за II квартал 2026: −42,00 € a compensar.) В поданной форме — то, что в ней указано: "
    + "сверьте; поправка следующим периодом или complementaria — решение владельца, Ledger ничего не применяет сам." });
  assert.deepEqual(third.issues, ["III квартал 2026: перенос из II квартала 2026 в зафиксированном составе 0,00 €, по внесённому результату 42,00 € — сверьте с поданной формой."]);
  assert.equal(JSON.stringify(withoutVatSource({ ...third, carry: was.carry, issues: was.issues })), fixture.answers["spainTax.quarter 3"], "303 3");
  // The open IV quarter, merged with the second queue: only its named changes — the deadline on the next working day
  // (item 21: 30.01.2027 is a Saturday) and the two «не задано» warnings of the input IVA (item 15); nothing else moves.
  const deadline = (text: string) => text.replaceAll("2027-01-30", "2027-02-01").replaceAll("30.01.2027", "01.02.2027");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 }) as { issues: string[] };
  const added = ["Дата получения счёта не задана: 1 — вычет взят по дате счёта; по закону — с квартала получения (ст. 99.Cuatro LIVA). Не задано — ждёт бухгалтера.",
    "Доля делового использования не задана: 1 — вычет полный; при смешанном использовании закон ограничивает вычет долей, для легкового авто презумпция 50 % (ст. 95 LIVA). Не задано — ждёт бухгалтера."];
  assert.deepEqual(fourth.issues.filter(issue => added.includes(issue)), added);
  assert.equal(JSON.stringify(withoutVatSource({ ...fourth, issues: fourth.issues.filter(issue => !added.includes(issue)) })), deadline(fixture.answers["spainTax.quarter 4"]), "303 4");
  assert.equal(JSON.stringify(await call("spainTax.reconcile", { year: 2026 })), deadline(fixture.answers["spainTax.reconcile"]));
});
