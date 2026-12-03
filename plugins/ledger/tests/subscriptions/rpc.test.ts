import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import { setup } from "../server/fixture.ts";

const esAccount = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
};
const ruAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type View = { id: string; title: string; period: string; sphere: string; category: string | null; state: string; hidden: boolean;
  expectedMinor: string; nextDate: string; currency: string; region: string; origin: string; edited: string[] };
type Forecast = { payments: { title: string; date: string; minor: string; currency: string; region: string; sphere: string }[];
  totals: { region: string; currency: string; sphere: string; minor: string; count: number }[] };

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", esAccount);
  const { id: ru } = await call<{ id: string }>("accounts.create", ruAccount);
  return { call, rpc, post, token, db: bb.storage.database(), es, ru };
}

async function csv(call: Call, id: string, lines: string[]) {
  const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
}
const list = async (call: Call, filter: object = {}) => (await call<{ rows: View[]; upcoming: Forecast }>("subscriptions.list", filter));

test("подписки находятся по операциям; у операции видна подписка; переводы и «не учитывать» не участвуют", async t => {
  const { call, es, ru } = await profile(t);
  await csv(call, es, [
    "n1,2026-09-07,-9.99,EUR,NETFLIX.COM · Pago con tarjeta · •• 1234", "n2,2026-10-07,-9.99,EUR,Netflix.com",
    "n3,2026-11-07,-9.99,EUR,NETFLIX.COM", "t1,2026-09-01,-500.00,EUR,Traspaso", "t2,2026-10-01,-500.00,EUR,Traspaso",
    "t3,2026-11-01,-500.00,EUR,Traspaso", "c1,2026-11-12,-3.50,EUR,Café Síntesis",
  ]);
  await csv(call, ru, ["r1,2026-09-15,-299.00,RUB,Синтетический Кинотеатр", "r2,2026-10-15,-299.00,RUB,Синтетический Кинотеатр",
    "r3,2026-11-15,-299.00,RUB,Синтетический Кинотеатр"]);
  await call("personal.label", { operations: ["t1", "t2", "t3"].map(id => ({ account: es, id })), sphere: "excluded", reason: "Синтетика" });
  const { rows, upcoming } = await list(call);
  assert.deepEqual(rows.map(row => [row.title, row.period, row.expectedMinor, row.currency, row.region, row.nextDate, row.state]), [
    ["Синтетический Кинотеатр", "month", "29900", "RUB", "RU", "2026-12-15", "active"],
    ["NETFLIX.COM", "month", "999", "EUR", "ES", "2026-12-07", "active"],
  ]);
  assert.deepEqual(upcoming.totals, [
    { region: "ES", currency: "EUR", sphere: "personal", minor: "999", count: 1, reimbursableMinor: "0" },
    { region: "RU", currency: "RUB", sphere: "personal", minor: "29900", count: 1, reimbursableMinor: "0" },
  ]);
  const { rows: operations } = await call<{ rows: { id: string; subscription: { title: string } | null }[] }>("personal.operations");
  assert.deepEqual(operations.filter(row => row.subscription).map(row => [row.id, row.subscription!.title]).sort(), [
    ["n1", "NETFLIX.COM"], ["n2", "NETFLIX.COM"], ["n3", "NETFLIX.COM"],
    ["r1", "Синтетический Кинотеатр"], ["r2", "Синтетический Кинотеатр"], ["r3", "Синтетический Кинотеатр"],
  ]);
  const card = await call<{ operations: { id: string; accountTitle: string }[] }>("subscriptions.get", { id: rows[1].id });
  assert.deepEqual(card.operations.map(row => row.id), ["n3", "n2", "n1"]);
  assert.deepEqual(await list(call, { region: "RU" }).then(value => value.rows.map(row => row.title)), ["Синтетический Кинотеатр"]);
});

test("смена сферы подписки — без молчаливой переразметки; «Применить к её операциям» с предпросмотром и повтором", async t => {
  const { call, es } = await profile(t);
  await csv(call, es, ["a1,2026-09-20,-20.00,EUR,Synthetic AI sub", "a2,2026-10-20,-20.00,EUR,Synthetic AI sub",
    "a3,2026-11-20,-20.00,EUR,Synthetic AI sub"]);
  const [found] = (await list(call)).rows;
  assert.deepEqual([found.sphere, found.category], ["personal", null]);
  const updated = await call<View>("subscriptions.update", { id: found.id, sphere: "business", category: "subscriptions" });
  assert.deepEqual([updated.sphere, updated.category, updated.edited], ["business", "subscriptions", ["sphere", "category"]]);
  const spheres = async () => (await call<{ rows: { id: string; sphere: string; category: string | null }[] }>("personal.operations"))
    .rows.map(row => [row.id, row.sphere, row.category]);
  assert.deepEqual(await spheres(), [["a3", "personal", null], ["a2", "personal", null], ["a1", "personal", null]]);

  const preview = await call<{ count: number; token: string; sphere: string }>("subscriptions.previewApply", { id: found.id });
  assert.deepEqual([preview.count, preview.sphere], [3, "business"]);
  await assert.rejects(call("subscriptions.applyToOperations", { id: found.id, confirmation: "0".repeat(64) }), { code: "conflict" });
  assert.deepEqual(await call("subscriptions.applyToOperations", { id: found.id, confirmation: preview.token }), { id: found.id, changed: 3 });
  assert.deepEqual(await spheres(), [["a3", "business", "subscriptions"], ["a2", "business", "subscriptions"], ["a1", "business", "subscriptions"]]);
  // A repeat after a lost answer returns what it did then.
  assert.deepEqual(await call("subscriptions.applyToOperations", { id: found.id, confirmation: preview.token }), { id: found.id, changed: 3 });
  assert.equal((await call<{ count: number }>("subscriptions.previewApply", { id: found.id })).count, 0);
});

test("ручная подписка, повтор создания, «это не подписка», «отменена», объединение; прогноз по валютам и сферам", async t => {
  const { call, es, db } = await profile(t);
  await csv(call, es, ["s1,2026-09-03,-4.00,EUR,Synthetic Storage EU", "s2,2026-10-03,-4.00,EUR,Synthetic Storage EU",
    "s3,2026-11-03,-4.00,EUR,Synthetic Storage EU", "x1,2026-09-04,-1.00,EUR,SYNTH STORAGE EXTRA", "x2,2026-10-04,-1.00,EUR,SYNTH STORAGE EXTRA",
    "x3,2026-11-04,-1.00,EUR,SYNTH STORAGE EXTRA", "f1,2026-09-10,-30.00,EUR,Synthetic Fuel Club", "f2,2026-10-10,-30.00,EUR,Synthetic Fuel Club",
    "f3,2026-11-10,-30.00,EUR,Synthetic Fuel Club"]);
  const manual = { id: "5f0c1d6e-0000-4000-8000-000000000003", title: "Синтетический хостинг", minor: "1500", currency: "EUR",
    region: "ES", period: "month", nextDate: "2026-12-20", sphere: "business", category: "subscriptions" };
  const created = await call<View>("subscriptions.create", manual);
  assert.deepEqual([created.origin, created.state, created.nextDate], ["manual", "active", "2026-12-20"]);
  assert.deepEqual(await call("subscriptions.create", manual), created);
  await assert.rejects(call("subscriptions.create", { ...manual, minor: "1600" }), { code: "conflict" });
  await assert.rejects(call("subscriptions.create", { ...manual, id: "5f0c1d6e-0000-4000-8000-000000000004", region: undefined }),
    { code: "invalid" });

  const byTitle = async (title: string) => (await list(call)).rows.find(row => row.title === title)!;
  const fuel = await byTitle("Synthetic Fuel Club");
  await call("subscriptions.hide", { id: fuel.id, hidden: true });
  assert.equal((await list(call)).rows.some(row => row.title === "Synthetic Fuel Club"), false);
  assert.deepEqual((await list(call, { hidden: true })).rows.map(row => row.title), ["Synthetic Fuel Club"]);

  const storage = await byTitle("Synthetic Storage EU");
  const extra = await byTitle("SYNTH STORAGE EXTRA");
  const merged = await call<View>("subscriptions.merge", { id: storage.id, other: extra.id });
  assert.equal(merged.id, storage.id);
  assert.deepEqual(await call("subscriptions.merge", { id: storage.id, other: extra.id }), merged);
  assert.equal((await call<{ operations: unknown[] }>("subscriptions.get", { id: storage.id })).operations.length, 6);
  assert.deepEqual((await list(call)).rows.map(row => row.title), ["Синтетический хостинг", "Synthetic Storage EU"]);

  const forecast = await call<Forecast>("subscriptions.forecast", { horizon: "30d" });
  assert.deepEqual(forecast.payments.map(row => [row.title, row.date, row.minor, row.sphere]), [
    ["Synthetic Storage EU", "2026-12-04", "100", "personal"], ["Синтетический хостинг", "2026-12-20", "1500", "business"],
  ]);
  await call("subscriptions.cancel", { id: created.id, date: "2026-12-01" });
  assert.deepEqual((await call<Forecast>("subscriptions.forecast", { horizon: "30d" })).totals,
    [{ region: "ES", currency: "EUR", sphere: "personal", minor: "100", count: 1, reimbursableMinor: "0" }]);
  const journal = () => db.prepare("SELECT action FROM ledger_subscription_journal ORDER BY sequence").all().map(row => (row as { action: string }).action);
  assert.deepEqual(journal(), ["create", "hide", "merge", "cancel"]);
  await call("subscriptions.cancel", { id: created.id, date: "2026-12-01" });
  assert.deepEqual(journal(), ["create", "hide", "merge", "cancel"]);
});

test("отказ сеанса до обработчика ничего не меняет", async t => {
  const { call, rpc, post, token, es, db } = await profile(t);
  await csv(call, es, ["a1,2026-09-20,-20.00,EUR,Synthetic AI sub", "a2,2026-10-20,-20.00,EUR,Synthetic AI sub",
    "a3,2026-11-20,-20.00,EUR,Synthetic AI sub"]);
  const [found] = (await list(call)).rows;
  await post("/owner/revoke", token);
  await assert.rejects(rpc("subscriptions.hide", { token, id: found.id, hidden: true }), { code: "forbidden", message: sessionRefusedMessage });
  assert.equal((db.prepare("SELECT count(*) AS n FROM ledger_subscription_decisions").get() as { n: number }).n, 0);
});

test("своя категория «Табак» — как продукты: одинаковая сумма раз в месяц не предлагается", async t => {
  const { call, es } = await profile(t);
  await csv(call, es, ["k1,2026-09-03,-5.00,EUR,Estanco sintetic 7", "k2,2026-10-03,-5.00,EUR,Estanco sintetic 7",
    "k3,2026-11-03,-5.00,EUR,Estanco sintetic 7"]);
  assert.deepEqual((await list(call)).rows.map(row => row.title), ["Estanco sintetic 7"]);
  await call("personal.createCategory", { id: "5f0c1d6e-0000-4000-8000-0000000000aa", name: "Табак", type: "expense" });
  await call("personal.label", { operations: ["k1", "k2", "k3"].map(id => ({ account: es, id })),
    category: "5f0c1d6e-0000-4000-8000-0000000000aa" });
  assert.deepEqual((await list(call)).rows, []);
});

test("ревью 1: цепочка объединений C→A→T — одна подписка с 18 операциями; «Разъединить» возвращает часть", async t => {
  const { call, es } = await profile(t);
  const lines = (prefix: string, day: string, amount: string, text: string) =>
    ["06", "07", "08", "09", "10", "11"].map((month, index) => `${prefix}${index},2026-${month}-${day},-${amount},EUR,${text}`);
  await csv(call, es, [...lines("t", "03", "5.00", "Synthetic Tee"), ...lines("a", "12", "9.00", "Other Alpha"),
    ...lines("c", "21", "15.00", "Third Gamma")]);
  const byTitle = async (title: string) => (await list(call)).rows.find(row => row.title === title)!;
  const [tee, alpha, gamma] = [await byTitle("Synthetic Tee"), await byTitle("Other Alpha"), await byTitle("Third Gamma")];
  await call("subscriptions.merge", { id: alpha.id, other: gamma.id });
  const merged = await call<View & { parts: { part: string; operations: number }[] }>("subscriptions.merge", { id: tee.id, other: alpha.id });
  assert.deepEqual(merged.parts.map(part => [part.part, part.operations]), [[alpha.id, 6], [gamma.id, 6]]);
  assert.deepEqual((await list(call)).rows.map(row => row.title), ["Synthetic Tee"]);
  assert.equal((await call<{ operations: unknown[] }>("subscriptions.get", { id: tee.id })).operations.length, 18);
  // A repeat after a lost answer changes nothing.
  assert.deepEqual(await call("subscriptions.merge", { id: tee.id, other: alpha.id }), merged);
  const split = await call<View & { parts: { part: string }[] }>("subscriptions.unmerge", { id: tee.id, part: gamma.id });
  assert.deepEqual(split.parts.map(part => part.part), [alpha.id]);
  assert.deepEqual((await list(call)).rows.map(row => row.title), ["Synthetic Tee", "Third Gamma"]);
  assert.deepEqual(await call("subscriptions.unmerge", { id: tee.id, part: gamma.id }), split);
});

test("ревью 1: после ручного возврата разметки — новый токен, применение меняет и отвечает фактом; ручная по умолчанию не трогается", async t => {
  const { call, es } = await profile(t);
  await csv(call, es, ["a1,2026-09-20,-20.00,EUR,Synthetic AI sub", "a2,2026-10-20,-20.00,EUR,Synthetic AI sub",
    "a3,2026-11-20,-20.00,EUR,Synthetic AI sub"]);
  // The owner labelled one charge by hand before.
  await call("personal.label", { operations: [{ account: es, id: "a1" }], category: "telecom" });
  const [found] = (await list(call)).rows;
  await call("subscriptions.update", { id: found.id, sphere: "business", category: "subscriptions" });
  type Preview = { count: number; manual: number; token: string };
  const first = await call<Preview>("subscriptions.previewApply", { id: found.id });
  assert.deepEqual([first.count, first.manual], [2, 1]);
  assert.deepEqual(await call("subscriptions.applyToOperations", { id: found.id, confirmation: first.token }), { id: found.id, changed: 2 });
  const labels = async () => (await call<{ rows: { id: string; sphere: string; category: string | null }[] }>("personal.operations"))
    .rows.map(row => [row.id, row.sphere, row.category]);
  assert.deepEqual(await labels(), [["a3", "business", "subscriptions"], ["a2", "business", "subscriptions"], ["a1", "personal", "telecom"]]);
  // The owner puts the two back by hand: a new preview is a new token, applying really changes them.
  await call("personal.label", { operations: [{ account: es, id: "a2" }, { account: es, id: "a3" }], sphere: "personal", category: "other" });
  const again = await call<Preview>("subscriptions.previewApply", { id: found.id, overwriteManual: true });
  assert.notEqual(again.token, first.token);
  assert.deepEqual([again.count, again.manual], [3, 3]);
  assert.deepEqual(await call("subscriptions.applyToOperations", { id: found.id, confirmation: again.token, overwriteManual: true }),
    { id: found.id, changed: 3 });
  assert.deepEqual(await labels(), [["a3", "business", "subscriptions"], ["a2", "business", "subscriptions"], ["a1", "business", "subscriptions"]]);
});

test("ревью 1: дата отмены — не позже чем через год", async t => {
  const { call, es } = await profile(t);
  await csv(call, es, ["a1,2026-09-20,-20.00,EUR,Synthetic AI sub", "a2,2026-10-20,-20.00,EUR,Synthetic AI sub",
    "a3,2026-11-20,-20.00,EUR,Synthetic AI sub"]);
  const [found] = (await list(call)).rows;
  await assert.rejects(call("subscriptions.cancel", { id: found.id, date: "9999-12-31" }), { code: "invalid" });
  const later = await call<View & { cancelledOn: string }>("subscriptions.cancel", { id: found.id, date: "2027-02-01" });
  assert.deepEqual([later.state, later.cancelledOn], ["active", "2027-02-01"]);
  const year = await call<Forecast>("subscriptions.forecast", { horizon: "12m" });
  assert.deepEqual(year.payments.map(row => row.date), ["2026-12-20", "2027-01-20"]);
});

test("ревью 2: правки видны в журнале; скрытое решение без операций — в скрытых, «операции не найдены»", async t => {
  const { call, es, db } = await profile(t);
  await csv(call, es, ["a1,2026-09-20,-20.00,EUR,Synthetic AI sub", "a2,2026-10-20,-20.00,EUR,Synthetic AI sub",
    "a3,2026-11-20,-20.00,EUR,Synthetic AI sub"]);
  const [found] = (await list(call)).rows;
  await call("subscriptions.update", { id: found.id, title: "ИИ", sphere: "business" });
  await call("subscriptions.hide", { id: found.id, hidden: true });
  const journal = db.prepare("SELECT action, detail FROM ledger_subscription_journal ORDER BY sequence").all()
    .map(row => [String((row as { action: string }).action), JSON.parse(String((row as { detail: string }).detail))]);
  assert.deepEqual(journal, [["update", { id: found.id, title: "ИИ", sphere: "business" }], ["hide", { id: found.id }]]);
  // Its operations leave the search («не учитывать»): the decision is kept among the hidden ones.
  await call("personal.label", { operations: ["a1", "a2", "a3"].map(id => ({ account: es, id })), sphere: "excluded", reason: "Синтетика" });
  const hidden = await call<{ rows: (View & { orphan: boolean })[] }>("subscriptions.list", { hidden: true });
  assert.deepEqual(hidden.rows.map(row => [row.id, row.title, row.orphan, row.currency]), [[found.id, "ИИ", true, "EUR"]]);
});

test("две ступени: «Похоже» — в списке, вне прогноза; «Да, подписка» — в прогнозе; «Нет» — скрыта", async t => {
  const { call, es } = await profile(t);
  // A busy payee: a 4,99 every month among purchases of 1–10 € under the same text.
  const lines: string[] = [];
  // Now and then a purchase of the very price: the 4,99 cannot be told apart for sure.
  const amounts = [4.99, 7.9, 2.3, 4.99, 6.6, 3.1, 8.4, 1.9, 2.8, 7.2, 1.5, 9.1];
  for (let month = 1; month <= 11; month++) {
    const mm = String(month).padStart(2, "0");
    lines.push(`p${month},2026-${mm}-03,-4.99,EUR,AMZN Mktp ES`);
    for (const [index, day] of [8, 12, 17, 21, 26].entries()) {
      lines.push(`b${month}x${index},2026-${mm}-${String(day).padStart(2, "0")},-${amounts[(month + index) % 12].toFixed(2)},EUR,AMZN Mktp ES`);
    }
  }
  await csv(call, es, lines);
  type Row = View & { confidence: string };
  const { rows, upcoming } = await call<{ rows: Row[]; upcoming: Forecast }>("subscriptions.list");
  const prime = rows.find(row => row.expectedMinor === "499")!;
  assert.equal(prime.confidence, "medium");
  assert.deepEqual(upcoming.payments, []);
  const confirmed = await call<Row>("subscriptions.confirm", { id: prime.id, confirmed: true });
  assert.equal(confirmed.confidence, "high");
  assert.deepEqual((await call<Forecast>("subscriptions.forecast", { horizon: "30d" })).payments.map(row => [row.date, row.minor]),
    [["2026-12-03", "499"]]);
  await call("subscriptions.confirm", { id: prime.id, confirmed: false });
  await call("subscriptions.hide", { id: prime.id, hidden: true });
  assert.equal((await list(call)).rows.some(row => row.id === prime.id), false);
});

test("срез 2: ручные с границами суммы и днём делят операции; «Возмещает» — клиент реестра, в списке и прогнозе", async t => {
  const { call, es } = await profile(t);
  await call("registry.add", { kind: "business", id: "biz-synth", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "client-itq", businessId: "biz-synth", name: "Клиент Синтез" });
  await csv(call, es, ["m1,2026-10-03,-190.00,EUR,ANTHROPIC CLAUDE", "m2,2026-11-03,-185.00,EUR,ANTHROPIC CLAUDE",
    "m3,2026-11-14,-200.00,EUR,ANTHROPIC CLAUDE", "m4,2026-11-20,-20.00,EUR,ANTHROPIC CREDITS"]);
  const base = { match: { kind: "contains", text: "anthropic" }, minMinor: "15000", maxMinor: "22000", minor: "19000",
    currency: "EUR", region: "ES", period: "month", sphere: "business", category: "subscriptions", reimbursedBy: "client-itq" };
  await call("subscriptions.create", { ...base, id: "5f0c1d6e-0000-4000-8000-0000000000d3", title: "Claude A",
    day: { day: 3, tolerance: 3 }, nextDate: "2026-12-03" });
  await call("subscriptions.create", { ...base, id: "5f0c1d6e-0000-4000-8000-0000000000d4", title: "Claude B",
    day: { day: 13, tolerance: 3 }, nextDate: "2026-12-13" });
  const result = await call<{ rows: (View & { reimbursedBy: string | null })[]; clients: { id: string; name: string }[];
    upcoming: { payments: { title: string; reimbursedBy: string | null }[]; totals: { reimbursableMinor: string }[] } }>("subscriptions.list");
  assert.deepEqual(result.clients, [{ id: "client-itq", name: "Клиент Синтез" }]);
  assert.deepEqual(result.rows.map(row => [row.title, row.sphere, row.reimbursedBy]),
    [["Claude A", "business", "client-itq"], ["Claude B", "business", "client-itq"]]);
  const operations = async (id: string) => (await call<{ operations: { id: string }[] }>("subscriptions.get", { id })).operations.map(row => row.id);
  assert.deepEqual(await operations("5f0c1d6e-0000-4000-8000-0000000000d3"), ["m2", "m1"]);
  assert.deepEqual(await operations("5f0c1d6e-0000-4000-8000-0000000000d4"), ["m3"]);
  assert.deepEqual(result.upcoming.payments.map(row => [row.title, row.reimbursedBy]), [["Claude A", "client-itq"], ["Claude B", "client-itq"]]);
  assert.deepEqual(result.upcoming.totals.map(row => row.reimbursableMinor), ["38000"]);
  // Not a registry client, a bound out of order, a day on a weekly one: refused.
  await assert.rejects(call("subscriptions.update", { id: "5f0c1d6e-0000-4000-8000-0000000000d4", reimbursedBy: "nobody" }), /Клиент не найден/);
  await assert.rejects(call("subscriptions.update", { id: "5f0c1d6e-0000-4000-8000-0000000000d4", minMinor: "30000" }), /Нижняя граница/);
  await assert.rejects(call("subscriptions.update", { id: "5f0c1d6e-0000-4000-8000-0000000000d4", period: "week" }), /не для недели/);
  // `null` takes «Возмещает» away: the sphere is the owner's again.
  const changed = await call<View & { reimbursedBy: string | null }>("subscriptions.update",
    { id: "5f0c1d6e-0000-4000-8000-0000000000d4", reimbursedBy: null, sphere: "personal" });
  assert.deepEqual([changed.reimbursedBy, changed.sphere], [null, "personal"]);
});

test("срез 2: personal.label сразу после изменения отдаёт свежую ссылку на подписку", async t => {
  const { call, es } = await profile(t);
  await csv(call, es, ["g1,2026-09-08,-30.00,EUR,Synthetic Gym", "g2,2026-10-08,-30.00,EUR,Synthetic Gym",
    "g3,2026-11-08,-30.00,EUR,Synthetic Gym"]);
  const [gym] = (await list(call)).rows;
  const answer = await call<{ rows: { id: string; subscription: { id: string; title: string } | null }[] }>("personal.label",
    { operations: [{ account: es, id: "g1" }], category: "subscriptions" });
  assert.deepEqual(answer.rows.map(row => [row.id, row.subscription]), [["g1", { id: gym.id, title: "Synthetic Gym" }]]);
  const excluded = await call<{ rows: { id: string; subscription: unknown }[] }>("personal.label",
    { operations: ["g1", "g2", "g3"].map(id => ({ account: es, id })), sphere: "excluded", reason: "Синтетика" });
  assert.deepEqual(excluded.rows.map(row => row.subscription), [null, null, null]);
});

test("ревью 5: клиент «Возмещает» удалён из реестра — карточка правится, отметка «клиент удалён»", async t => {
  const { call, es, db } = await profile(t);
  await call("registry.add", { kind: "business", id: "biz-synth", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "client-gone", businessId: "biz-synth", name: "Клиент Ушёл" });
  await csv(call, es, ["o1,2026-09-16,-229.00,EUR,OpenAI Codex", "o2,2026-10-16,-229.00,EUR,OpenAI Codex",
    "o3,2026-11-16,-229.00,EUR,OpenAI Codex"]);
  const [codex] = (await list(call)).rows;
  await call("subscriptions.update", { id: codex.id, reimbursedBy: "client-gone" });
  db.prepare("DELETE FROM ledger_registry_records WHERE kind='client' AND id='client-gone'").run();
  // The card sends every field back, «Возмещает» unchanged: the other fields save.
  const changed = await call<View & { reimbursedBy: string | null; clientGone: boolean }>("subscriptions.update",
    { id: codex.id, title: "Codex", reimbursedBy: "client-gone" });
  assert.deepEqual([changed.title, changed.reimbursedBy, changed.clientGone], ["Codex", "client-gone", true]);
  const after = await call<{ upcoming: { totals: { reimbursableMinor: string }[] } }>("subscriptions.list");
  assert.deepEqual(after.upcoming.totals.map(row => row.reimbursableMinor), ["0"]);
  // A new unknown client is still refused.
  await assert.rejects(call("subscriptions.update", { id: codex.id, reimbursedBy: "client-other" }), /Клиент не найден/);
});
