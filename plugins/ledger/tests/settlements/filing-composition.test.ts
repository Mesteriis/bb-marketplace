// The composition of a filed declaration is the list the owner confirms when recording the filing (review 3 of the K1
// audit): 303 and 349 each their own, the day on the form given by the owner, documents of that day (or after the
// quarter when the day is not known) chosen one by one. Literals of the reviewer's E1–E4. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";
import { figures, port, recordFiling, rectify } from "./filing.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
/** A declaration's document in the AEAT archive, with the date it carries; the filing itself is recorded apart. */
async function archive(stand: Stand, year: number, quarter: number, model: "303" | "349", documentOn: string | null) {
  const period = `p${year}-${quarter}`;
  const document = `${period}-${randomUUID().slice(0, 8)}`;
  await stand.call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year, code: `${quarter}T` }).catch(() => undefined);
  await stand.call("taxArchive.add", { kind: "document", id: `${document}-doc`, periodId: period, name: `${model}-${quarter}T.pdf`,
    contentType: "application/pdf", contentBase64: "YWJj", issuedOn: documentOn });
  await stand.call("taxArchive.add", { kind: "declaration", id: `${document}-d`, periodId: period, model, formVersion: String(year),
    documentId: `${document}-doc`, filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}
const rectifications = async (stand: Stand, year: number, quarter: number) =>
  ((await stand.call("spainTax.quarter", { year, quarter })).form349.rectifications ?? []).map((row: any) => [row.period, row.declaredMinor, row.correctedMinor]);

test("E1: 6 400,00 € от 05.12, 303 и 349 IV поданы 25.01, исправление −45,32 € 28.01, подача записана 05.02 (303, затем 349) — по разу в 303 и в 349", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-4532");
  await stand.travel("2027-02-05");
  for (const model of ["303", "349"] as const) {
    await archive(stand, 2026, 4, model, "2027-01-25");
    const preview = await recordFiling(stand.call, model, 2026, 4, "2027-01-25");
    // The correction is after the day on the form: «не вошло», with no choice to make.
    assert.deepEqual([preview.excluded.map((row: any) => row.date), preview.choose], [["2027-01-28"], []]);
  }
  const fourth = await figures(stand, 2026, 4);
  const first = await figures(stand, 2027, 1);
  assert.deepEqual([fourth.base, fourth.s349], [640000n, ["640000"]]);
  assert.deepEqual([first.base, await rectifications(stand, 2027, 1)], [-4532n, [["4T", "640000", "635468"]]]);
  const after = (await stand.call("spainTax.quarter", { year: 2026, quarter: 4 })).afterFiling;
  assert.match(after.note, /Не вошло в декларацию — 1, база −45,32\s€, IVA 0,00\s€: учтено в периоде исправления\./u);
});

test("E3: подача без даты — день не угадывается: исправление после квартала владелец относит сам, по каждому; «вошло» — остаётся в IV", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-4532");
  await stand.travel("2027-02-05");
  await archive(stand, 2026, 4, "303", null);
  const preview = await stand.call("spainTax.previewFiling", { model: "303", year: 2026, quarter: 4, filedOn: null });
  assert.deepEqual([preview.included.length, preview.excluded.length, preview.choose.map((row: any) => row.date)], [1, 0, ["2027-01-28"]]);
  // No default: without the owner's word the filing is not recorded.
  await assert.rejects(stand.call("spainTax.recordFiling", { model: "303", year: 2026, quarter: 4, filedOn: null, choices: {}, confirmation: preview.token }),
    { code: "invalid", message: "Укажите по каждому документу, вошёл ли он в декларацию: не указано — 1." });
  await stand.call("spainTax.recordFiling", { model: "303", year: 2026, quarter: 4, filedOn: null,
    choices: { [preview.choose[0].key]: "in" }, confirmation: preview.token });
  assert.deepEqual([(await figures(stand, 2026, 4)).base, (await figures(stand, 2027, 1)).base], [635468n, 0n]);
  // 349 is not filed: its IV is live and holds the correction once.
  assert.deepEqual([(await figures(stand, 2026, 4)).s349, await rectifications(stand, 2027, 1)], [["635468"], []]);
});

test("E4: тот же день подачи — исправление −10,00 записано до подачи, −20,00 после: владелец относит каждое; 303 и 349 по разу", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-25");
  const before = await rectify(stand, invoice.id, "2027-01-25", "-1000");
  const after = await rectify(stand, invoice.id, "2027-01-25", "-2000");
  const [early, late] = [before.rectifications[0].id, after.rectifications[1].id];
  const choose = (key: string) => key.includes(early) ? "in" as const : key.includes(late) ? "out" as const : (() => { throw new Error(key); })();
  for (const model of ["349", "303"] as const) {
    await archive(stand, 2026, 4, model, "2027-01-25");
    const preview = await recordFiling(stand.call, model, 2026, 4, "2027-01-25", choose);
    assert.equal(preview.choose.length, 2);
  }
  const fourth = await figures(stand, 2026, 4);
  assert.deepEqual([fourth.base, fourth.s349], [639000n, ["639000"]]);
  assert.deepEqual([(await figures(stand, 2027, 1)).base, await rectifications(stand, 2027, 1)], [-2000n, [["4T", "639000", "637000"]]]);
  // The package: R/1 in IV, R/2 in I — each once.
  const billing = port(stand);
  const numbers = (from: string, until: string) => [...billing.readIssued({ projectId: "proj", from, until })].map(row => row.number);
  assert.deepEqual([numbers("2026-10-01", "2027-01-01"), numbers("2027-01-01", "2027-04-01")], [["DEAL/2026/1", "DEAL/2027/R/1"], ["DEAL/2027/R/2"]]);
});

test("E2: документ архива с более ранней датой после записи подачи ничего не двигает — состав записан, день подачи указан владельцем", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-20");
  await rectify(stand, invoice.id, "2027-01-20", "-4532");
  await stand.travel("2027-01-25");
  for (const model of ["303", "349"] as const) {
    await archive(stand, 2026, 4, model, "2027-01-25");
    await recordFiling(stand.call, model, 2026, 4, "2027-01-25");
  }
  const shown = [await figures(stand, 2026, 4), await figures(stand, 2027, 1)];
  await stand.travel("2027-02-10");
  for (const model of ["303", "349"] as const) await archive(stand, 2026, 4, model, "2027-01-15");
  const now = [await figures(stand, 2026, 4), await figures(stand, 2027, 1)];
  assert.deepEqual(now.map(row => [row.base, row.quota, row.s349]), shown.map(row => [row.base, row.quota, row.s349]));
  assert.deepEqual(now.map(row => row.base), [635468n, 0n]);
  assert.deepEqual(await rectifications(stand, 2027, 1), []);
  // Recorded once: a second filing of the same quarter is refused.
  await assert.rejects(stand.call("spainTax.previewFiling", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-15" }),
    { code: "conflict", message: "Подача 303 за IV квартал 2026 уже записана." });
});

test("свойство: 300 наборов, запись подачи через 0–10 дней, 303 и 349 в любом порядке — каждое исправление по разу в 303 и в 349, поданное не меняется, документ в одном пакете", { timeout: 1_800_000 }, async t => {
  // mulberry32 with a fixed seed: every run the same 300 sets.
  let seed = 20261208;
  const next = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % n;
  };
  const day = (base: string, offset: number) => new Date(Date.parse(`${base}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  for (let round = 0; round < 300; round++) await t.test(`набор ${round}`, async t => {
    const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
    const december = Array.from({ length: 1 + next(3) }, () => day("2026-12-01", next(20))).sort();
    const invoices: { id: string; minor: bigint }[] = [];
    for (const [index, on] of december.entries()) {
      const minor = BigInt(50_000 + next(500_000));
      invoices.push({ ...await stand.issue(on, [{ description: "Работы", minor: minor.toString() }], {}, index === 0), minor });
    }
    const filedOn = day("2027-01-03", next(27));
    const recordOn = day(filedOn, next(11));
    const models: ("303" | "349")[] = next(3) === 0 ? ["303"] : next(2) ? ["303", "349"] : ["349", "303"];
    const corrections = Array.from({ length: 1 + next(4) }, () => day("2027-01-02", next(45))).sort();
    // Every event in the order of days; on the day of recording the filing comes first or last at random.
    const events = [...corrections.map(on => ({ on, kind: "correction" as const })), { on: recordOn, kind: "record" as const }]
      .sort((a, b) => a.on.localeCompare(b.on) || (a.kind === "record" ? (next(2) ? -1 : 1) : 0));
    let corrected = 0n;
    let atRecord: { fourth: Awaited<ReturnType<typeof figures>>; ids: string[] } | null = null;
    const billing = port(stand);
    const ids = (from: string, until: string) => [...billing.readIssued({ projectId: "proj", from, until })].map(row => row.id);
    for (const event of events) {
      await stand.travel(event.on);
      if (event.kind === "correction") {
        const target = invoices[next(invoices.length)];
        const minor = BigInt(1 + next(2000));
        if (target.minor - minor < 0n) continue;
        await rectify(stand, target.id, event.on, `-${minor}`);
        target.minor -= minor;
        corrected += minor;
        continue;
      }
      for (const model of models) {
        await archive(stand, 2026, 4, model, filedOn);
        await recordFiling(stand.call, model, 2026, 4, filedOn, () => next(2) ? "in" : "out");
      }
      atRecord = { fourth: await figures(stand, 2026, 4), ids: ids("2026-10-01", "2027-01-01") };
    }
    const total = invoices.reduce((sum, row) => sum + row.minor, 0n);
    const fourth = await figures(stand, 2026, 4);
    const first = await figures(stand, 2027, 1);
    const sum = (list: string[]) => list.reduce((value, minor) => value + BigInt(minor), 0n);
    // Exactly once in 303: what IV holds plus what moved to I is what the invoices are now.
    assert.equal(fourth.base + first.base, total, `набор ${round}: 303 — ${fourth.base} + ${first.base} ≠ ${total}`);
    // Exactly once in 349: IV's lines, I's lines and I's rectifications of IV.
    const rect = (first.r349 as [string, string][]).reduce((value: bigint, [declared, now]) => value + BigInt(now) - BigInt(declared), 0n);
    assert.equal(sum(fourth.s349) + sum(first.s349) + rect, total, `набор ${round}: 349 — ${sum(fourth.s349)} + ${sum(first.s349)} + ${rect} ≠ ${total}`);
    // What was filed stays as filed.
    assert.equal(fourth.base, atRecord!.fourth.base, `набор ${round}: 303 IV изменилась после подачи`);
    if (models.includes("349")) assert.deepEqual(fourth.s349, atRecord!.fourth.s349, `набор ${round}: 349 IV изменилась после подачи`);
    // A document of IV's package at the filing stays there; no document in two packages.
    const now4 = ids("2026-10-01", "2027-01-01");
    const now1 = ids("2027-01-01", "2027-04-01");
    for (const id of atRecord!.ids) assert.ok(now4.includes(id) && !now1.includes(id), `набор ${round}: ${id} ушёл из пакета IV`);
    assert.equal(new Set([...now4, ...now1]).size, now4.length + now1.length, `набор ${round}: документ в двух пакетах`);
    void corrected;
  });
});
