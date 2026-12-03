import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, payeeKey, type Charge } from "../../src/core/subscriptions/detect.ts";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import { resolveSubscriptions, type Decision } from "../../src/core/subscriptions/resolve.ts";

let sequence = 0;
function charge(date: string, minor: string, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-es", id: `op-${String(sequence).padStart(5, "0")}`, date, minor, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null, ...extra };
}
const monthly = (dates: readonly string[], minor: string, description: string, extra: Partial<Charge> = {}) =>
  dates.map(date => charge(date, minor, description, extra));
const brief = (row: { title: string; period: string; expectedMinor: string; nextDate: string }) =>
  [row.title, row.period, row.expectedMinor, row.nextDate];

test("получатель: маска карты, регистр и служебные слова не различают; разные имена — разные", () => {
  assert.equal(payeeKey("Anthropic* claude sub · Pago con tarjeta · •• 1234"), "anthropic sub");
  assert.equal(payeeKey("ANTHROPIC* CLAUDE SUB"), "anthropic sub");
  assert.equal(payeeKey("Compra tarjeta 4567 NETFLIX.COM 20261105 Madrid"), "netflix");
  assert.equal(payeeKey("SPOTIFY P3A1B2C9D Stockholm"), "spotify");
  assert.equal(payeeKey("•• 1234 · 05.11.2026"), null);
});

test("месячная 20,00 € 12 раз с дрожанием ±3 дня — одна подписка, период месяц, следующая дата и сумма", () => {
  const dates = ["2025-12-15", "2026-01-12", "2026-02-17", "2026-03-15", "2026-04-18", "2026-05-13", "2026-06-15",
    "2026-07-16", "2026-08-12", "2026-09-15", "2026-10-17", "2026-11-14"];
  const found = detect(monthly(dates, "-2000", "Anthropic* claude sub · Pago con tarjeta · •• 1234"), "2026-12-03");
  assert.deepEqual(found.map(brief), [["Anthropic* claude sub", "month", "2000", "2026-12-14"]]);
  assert.deepEqual([found[0].lastDate, found[0].lastMinor, found[0].amount, found[0].total12mMinor, found[0].state],
    ["2026-11-14", "2000", { kind: "stable" }, "24000", "active"]);
  assert.equal(found[0].operations.length, 12);
});

test("годовая 99 € два года подряд — год", () => {
  const found = detect([charge("2024-03-02", "-9900", "JetBrains Synthetic"), charge("2025-03-05", "-9900", "JETBRAINS SYNTHETIC")],
    "2026-01-10");
  assert.deepEqual(found.map(brief), [["JETBRAINS SYNTHETIC", "year", "9900", "2026-03-05"]]);
});

test("два тарифа одного получателя — две подписки; рост 20 → 22 € — одна с ростом цены", () => {
  const months = ["2026-06-03", "2026-07-03", "2026-08-03", "2026-09-03", "2026-10-03", "2026-11-03"];
  const found = detect([
    ...monthly(months, "-2000", "OPENAI *CHATGPT SUBSCR"),
    ...monthly(months.map(date => date.replace(/03$/u, "08")), "-20000", "OpenAI *ChatGPT Subscr"),
  ], "2026-12-01");
  assert.deepEqual(found.map(row => [row.expectedMinor, row.period]).sort(), [["2000", "month"], ["20000", "month"]]);
  assert.notEqual(found[0].id, found[1].id);

  const raised = detect([...monthly(months.slice(0, 3), "-2000", "Synthetic Notes"),
    ...monthly(months.slice(3), "-2200", "Synthetic Notes")], "2026-12-01");
  assert.equal(raised.length, 1);
  assert.deepEqual([raised[0].expectedMinor, raised[0].priceRise, raised[0].priceHistory],
    ["2200", true, [{ date: "2026-09-03", fromMinor: "2000", toMinor: "2200" }]]);
});

test("разные получатели одной суммы (Netflix и Spotify 9,99) — две подписки", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const found = detect([...monthly(months, "-999", "NETFLIX.COM"), ...monthly(months, "-999", "Spotify AB")], "2026-12-01");
  assert.deepEqual(found.map(row => row.key).sort(), ["netflix", "spotify"]);
});

test("переводы между своими и «не учитывать» не участвуют; меньше трёх месячных — не подписка", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const found = detect([
    ...monthly(months, "-50000", "Traspaso a cuenta propia", { sphere: "transfer" }),
    ...monthly(months, "-1500", "Gimnasio Synthetic", { sphere: "excluded" }),
    ...monthly(months.slice(0, 2), "-700", "Synthetic Cloud"),
  ], "2026-12-01");
  assert.deepEqual(found, []);
});

test("нет списания 45 дней у месячной — «возможно отменена»", () => {
  const found = detect(monthly(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01"], "-1000", "Synthetic Music"), "2026-11-15");
  assert.deepEqual([found[0].nextDate, found[0].state], ["2026-11-01", "maybe_cancelled"]);
  assert.equal(detect(monthly(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01"], "-1000", "Synthetic Music"), "2026-11-04")[0].state,
    "active");
});

test("сфера и категория по умолчанию — большинство разметки операций", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const rows = monthly(months, "-2000", "Synthetic Dev Tool", { category: "subscriptions" });
  rows[1].sphere = "business";
  rows[2].sphere = "business";
  rows[3].sphere = "business";
  rows[0].category = "other";
  const [found] = detect(rows, "2026-12-01");
  assert.deepEqual([found.sphere, found.category], ["business", "subscriptions"]);
});

const decisionsFor = (decisions: Decision[]) => decisions;

test("решения владельца: ручная без истории в прогнозе, «это не подписка» не предлагается, отменённая не в прогнозе", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const charges = [...monthly(months, "-999", "NETFLIX.COM"), ...monthly(months, "-1299", "Synthetic Video"),
    ...monthly(months, "-49900", "Яндекс Плюс", { currency: "RUB", region: "RU", account: "acct-ru" })];
  const detected = detect(charges, "2026-12-01");
  const netflix = detected.find(row => row.key === "netflix")!;
  const video = detected.find(row => row.title === "Synthetic Video")!;
  const decisions = decisionsFor([
    { id: netflix.id, kind: "detected", anchor: netflix.operations.map(row => [row.account, row.id]), hidden: true },
    { id: video.id, kind: "detected", anchor: video.operations.map(row => [row.account, row.id]), cancelled: "2026-11-20" },
    { id: "5f0c1d6e-0000-4000-8000-000000000001", kind: "manual", title: "Synthetic Hosting", minor: "1500", currency: "EUR",
      region: "ES", period: "month", nextDate: "2026-12-20", sphere: "business", category: "subscriptions" },
  ]);
  const subscriptions = resolveSubscriptions(charges, decisions, "2026-12-01");
  assert.deepEqual(subscriptions.filter(row => !row.hidden).map(row => [row.title, row.state]).sort(),
    [["Synthetic Hosting", "active"], ["Synthetic Video", "cancelled"], ["Яндекс Плюс", "active"]]);
  const plan = forecast(subscriptions, "2026-12-01", "30d");
  assert.deepEqual(plan.payments.map(row => [row.title, row.date, row.minor, row.currency, row.region, row.sphere]), [
    ["Яндекс Плюс", "2026-12-10", "49900", "RUB", "RU", "personal"],
    ["Synthetic Hosting", "2026-12-20", "1500", "EUR", "ES", "business"],
  ]);
});

test("прогноз 30 дней: EUR и RUB раздельно, личные и autónomo раздельно", () => {
  const months = ["2026-09-05", "2026-10-05", "2026-11-05"];
  const charges = [
    ...monthly(months, "-2000", "Synthetic AI"),
    ...monthly(months, "-1000", "Synthetic Storage", { sphere: "business" }),
    ...monthly(months, "-500", "Synthetic Notes", { sphere: "business" }),
    ...monthly(months, "-29900", "Синтетический Кинотеатр", { currency: "RUB", region: "RU", account: "acct-ru" }),
  ];
  const plan = forecast(resolveSubscriptions(charges, [], "2026-11-20"), "2026-11-20", "30d");
  assert.deepEqual(plan.totals, [
    { region: "ES", currency: "EUR", sphere: "personal", minor: "2000", count: 1, reimbursableMinor: "0" },
    { region: "ES", currency: "EUR", sphere: "business", minor: "1500", count: 2, reimbursableMinor: "0" },
    { region: "RU", currency: "RUB", sphere: "personal", minor: "29900", count: 1, reimbursableMinor: "0" },
  ]);
  assert.deepEqual([plan.from, plan.to], ["2026-11-20", "2026-12-20"]);
  const year = forecast(resolveSubscriptions(charges, [], "2026-11-20"), "2026-11-20", "12m");
  assert.deepEqual([year.to, year.payments.filter(row => row.title === "Synthetic AI").length], ["2027-11-20", 12]);
});

test("правка, объединение и шаблон ручной подписки", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const charges = [...monthly(months, "-999", "Synthetic Cloud EU"), ...monthly(months, "-300", "SYNTH CLOUD STORAGE"),
    ...monthly(months, "-450", "Gym Synthetic Club")];
  const detected = detect(charges, "2026-12-01");
  const cloud = detected.find(row => row.title === "Synthetic Cloud EU")!;
  const storage = detected.find(row => row.title === "SYNTH CLOUD STORAGE")!;
  const decisions: Decision[] = [
    { id: cloud.id, kind: "detected", anchor: cloud.operations.map(row => [row.account, row.id]), title: "Облако", period: "month",
      sphere: "business", category: "subscriptions",
      merged: [{ from: storage.id, anchor: storage.operations.map(row => [row.account, row.id]) }] },
    { id: "5f0c1d6e-0000-4000-8000-000000000002", kind: "manual", title: "Спортзал", match: { kind: "pattern", text: "gym*club" },
      minor: "450", currency: "EUR", region: "ES", period: "month", nextDate: "2026-12-10", sphere: "personal", category: null },
  ];
  const result = resolveSubscriptions(charges, decisions, "2026-12-01");
  assert.deepEqual(result.map(row => [row.title, row.operations.length, row.sphere, row.origin]).sort(), [
    ["Облако", 8, "business", "detected"], ["Спортзал", 4, "personal", "manual"],
  ]);
  const gym = result.find(row => row.title === "Спортзал")!;
  assert.deepEqual([gym.lastDate, gym.nextDate], ["2026-11-10", "2026-12-10"]);
});

test("решение переходит к найденной подписке при смене идентификатора (дозагрузка старых выписок)", () => {
  const months = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"];
  const charges = monthly(months, "-999", "Synthetic Radio");
  const [first] = detect(charges, "2026-12-01");
  const decision: Decision = { id: first.id, kind: "detected", anchor: first.operations.map(row => [row.account, row.id]),
    title: "Радио" };
  const older = charge("2026-07-10", "-999", "SYNTHETIC RADIO");
  const result = resolveSubscriptions([older, ...charges], [decision], "2026-12-01");
  assert.deepEqual(result.map(row => [row.title, row.operations.length]), [["Радио", 5]]);
  // The found id moved with the older charge; the subscription keeps the decision's id.
  assert.notEqual(detect([older, ...charges], "2026-12-01")[0].id, first.id);
  assert.equal(result[0].id, first.id);
});

test("20 000 операций обрабатываются не дольше 200 мс", () => {
  const rows: Charge[] = [];
  for (let index = 0; index < 20_000; index++) {
    const day = new Date(Date.UTC(2024, 0, 1) + (index % 1000) * 86_400_000).toISOString().slice(0, 10);
    rows.push({ account: "acct-es", id: `p-${index}`, date: day, minor: `-${100 + (index % 37) * 13}`, currency: index % 5 ? "EUR" : "RUB",
      description: `Synthetic Shop ${index % 400} Card •• ${1000 + (index % 9)}`, region: index % 5 ? "ES" : "RU",
      sphere: "personal", category: null });
  }
  for (let month = 0; month < 24; month++) {
    rows.push(charge(`${2024 + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, "0")}-07`, "-1999", "Synthetic Stream"));
  }
  // CPU time of this thread, the best of five warm runs: the code's own cost. The other test files running beside it
  // stretch the wall clock and the process's helper threads, not this.
  const times: number[] = [];
  let result = resolveSubscriptions(rows, [], "2026-01-01");
  for (let run = 0; run < 5; run++) {
    const started = process.threadCpuUsage();
    result = resolveSubscriptions(rows, [], "2026-01-01");
    const used = process.threadCpuUsage(started);
    times.push((used.user + used.system) / 1000);
  }
  const elapsed = Math.min(...times);
  assert.ok(result.some(row => row.title === "Synthetic Stream"));
  assert.ok(elapsed <= 200, `обработка заняла ${elapsed.toFixed(0)} мс`);
});

test("неделя — только со стабильной суммой: покупки продуктов раз в неделю не подписка", () => {
  const shop = ["2026-11-02", "2026-11-09", "2026-11-16"].map((date, index) =>
    charge(date, ["-4250", "-1820", "-2500"][index], "Pago con tarjeta · MERCADONA SINTESIS · Tarjeta •• 1111"));
  assert.deepEqual(detect(shop, "2026-11-20"), []);
  // From review 1: a week needs four charges at least.
  const lessons = ["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"].map(date => charge(date, "-1500", "Pago con tarjeta · Synthetic Yoga Studio · Tarjeta •• 1111"));
  assert.deepEqual(detect(lessons, "2026-11-20").map(brief), [["Synthetic Yoga Studio", "week", "1500", "2026-11-23"]]);
});
