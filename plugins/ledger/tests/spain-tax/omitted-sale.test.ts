// Review 5 of the K1 audit, 3: a sale a filed 303 did not hold at all is no line of the next 303. Its output IVA is
// corrected by an autoliquidación of its own period (LGT art. 122; LIVA art. 89.Cinco for a higher quota); the next
// quarter lists it apart and leaves it out of its casillas. Before: 303 I 2027 counted it in 07/09 (250,00 / 52,50,
// result 52,50) for a Spanish client, in 59 (250,00) for an EU one. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { boxesOf, omittedSale } from "./omitted-sale.ts";

const note = (name: string, vat: string) => `Не вошло в поданную 303 за IV квартал 2026 — «${name}», счёт № 2 от 30.11.2026, база 250,00 €, IVA ${vat} €: `
  + "подаётся autoliquidación rectificativa (complementaria) за тот период (ст. 122 LGT, ст. 89.Cinco LIVA), в 303 этого квартала не входит.";

test("проверка 5, 3: счёт MacTower за ноябрь (испанский клиент, 250,00 €) импортирован после подачи 303 IV — в I не в casillas, отдельно, complementaria за IV", async t => {
  const { call } = await omittedSale(t, "ES");
  const first = await call("spainTax.quarter", { year: 2027, quarter: 1 });
  assert.deepEqual([boxesOf(first, ["07", "09", "27"]), first.resultMinor], [{ "07": "0", "09": "0", "27": "0" }, "0"]);
  assert.deepEqual(first.complementary, [{ kind: "sale", id: "arch:2026:2", date: "2026-11-30", title: "Cliente Síntesis", reference: "2", year: 2026, quarter: 4,
    baseMinor: "25000", vatMinor: "5250" }]);
  assert.ok(first.issues.includes(note("Cliente Síntesis", "52,50")), first.issues.join("\n"));
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([boxesOf(fourth, ["07", "09"]), fourth.resultMinor], [{ "07": "100000", "09": "21000" }, "21000"]);
  assert.match(fourth.afterFiling.note, /Не вошло в декларацию — 1, база 250,00 €, IVA 52,50 €: подаётся autoliquidación rectificativa \(complementaria\) за этот период \(ст\. 122 LGT\) — в следующую 303 не переносится\./u);
  // Not a document of I's filing: the preview of 303 I does not offer it.
  const preview = await call("spainTax.previewFiling", { model: "303", year: 2027, quarter: 1, filedOn: null }).catch((error: Error) => error);
  assert.ok(preview instanceof Error || ![...preview.included, ...preview.excluded, ...preview.choose].some((row: any) => row.key === "sale:arch:2026:2"));
});

test("проверка 5, 3 (литерал C): тот же счёт клиенту ЕС после подачи 303 и 349 IV — 59 I без него, отдельно в 303 и в 349 за 4T", async t => {
  const { call } = await omittedSale(t, "DE");
  const first = await call("spainTax.quarter", { year: 2027, quarter: 1 });
  assert.deepEqual(boxesOf(first, ["59"]), { "59": "0" });
  assert.deepEqual(first.complementary.map((row: any) => [row.id, row.year, row.quarter, row.baseMinor, row.vatMinor]), [["arch:2026:2", 2026, 4, "25000", "0"]]);
  assert.ok(first.issues.includes(note("Kunde Synthese GmbH", "0,00")));
  assert.deepEqual(first.form349.complementary.map((row: any) => [row.period, row.baseMinor]), [["4T", "25000"]]);
  assert.deepEqual(first.form349.rows, []);
});
