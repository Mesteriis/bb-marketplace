// Small slice 14, item 3: a savings account of the owner — opened and kept open without requisites. Stored as a current
// account without requisites (a form build 0580be3b reads: its kinds are «current», «credit», «cash» only, strictly);
// shown as «savings» because the owner can open no current account without requisites. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { setup } from "../server/fixture.ts";

const earlierKind = z.enum(["current", "credit", "cash"]);

test("накопительный счёт: создаётся без реквизитов, открыт; в базе — прежний вид «current» без реквизитов; виден как «savings»", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  // Was: «Для открытого счёта нужны полные реквизиты.»
  const created = await call<{ id: string; kind: string; closedOn?: string; complete: boolean }>("accounts.create",
    { bank: "Т-Банк", country: "RU", purpose: "personal", kind: "savings", currencies: ["RUB"] });
  assert.deepEqual([created.kind, created.closedOn, created.complete], ["savings", undefined, false]);
  const stored = bb.storage.database().prepare("SELECT origin, body, requisites FROM ledger_owner_accounts WHERE id=?").get(created.id) as Record<string, string | null>;
  const body = JSON.parse(String(stored.body)) as { kind: string };
  assert.deepEqual([stored.origin, body.kind, stored.requisites, earlierKind.safeParse(body.kind).success], ["owner", "current", null, true]);
  const { accounts } = await call<{ accounts: { id: string; kind: string }[] }>("accounts.list");
  assert.deepEqual(accounts.filter(row => row.id === created.id).map(row => row.kind), ["savings"]);
  // A savings account takes no credit; an open current account still needs its requisites.
  await assert.rejects(call("accounts.create", { bank: "Т-Банк", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"] }),
    { message: "Для открытого счёта нужны полные реквизиты." });
});

test("выбор расчётного счёта договора: накопительный не предлагается, архивный тоже", async () => {
  const { settlementChoices } = await import("../../src/ui/accounts/model.ts");
  const view = (id: string, kind: string, extra: object = {}) => ({ id, bank: id, country: "RU", purpose: "personal", kind, currencies: ["RUB"],
    origin: "owner", scheme: null, mask: null, complete: false, archived: false, credit: null, ...extra });
  assert.deepEqual(settlementChoices([view("Копилка", "savings"), view("Т-Банк", "current"), view("Старый", "current", { archived: true, closedOn: "2026-01-01" })] as never)
    .map(row => row.id), ["Т-Банк"]);
});

// Second turn of small slice 14: the screen offering no savings account is no guard — a key typed by hand, by an agent or
// by an import reaches the server. It refuses both fields with a plain sentence.
test("сервер: накопительный счёт не становится расчётным счётом договора и счётом в карточке предпринимателя", { timeout: 60_000 }, async t => {
  const { settlementStand } = await import("../settlements/fixture.ts");
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const savings = await stand.call<{ id: string; kind: string }>("accounts.create",
    { bank: "BBVA ahorro", country: "ES", purpose: "business", businessId: "biz", kind: "savings", currencies: ["EUR"] });
  assert.equal(savings.kind, "savings");
  const before = await stand.call("registry.settlementForContract", { clientId: "client", contractId: "deal" });
  await assert.rejects(stand.call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR",
    accountId: savings.id }), { message: "Накопительный счёт ведётся без реквизитов: расчётным счётом договора он быть не может. Выберите текущий счёт." });
  assert.deepEqual(await stand.call("registry.settlementForContract", { clientId: "client", contractId: "deal" }), before);
  const business = (await stand.call<{ items: Record<string, unknown>[] }>("registry.list", { kind: "business" })).items[0]!;
  await assert.rejects(stand.call("registry.update", { record: { ...business, card: { legalStatus: "Autónomo", accounts: [{ id: savings.id, primary: true }] } },
    expected: business }), { message: "Счёт 1 карточки — накопительный: он ведётся без реквизитов, в карточку его не привязать. Привяжите текущий счёт SEPA." });
});

// Review of small slice 14, item 1: a closed savings account showed as current, and reopening it as shown was refused
// («нужны полные реквизиты»). It keeps its kind when closed — stored as before, so build e138b79b reads it unchanged.
test("закрытый накопительный счёт остаётся накопительным; переоткрывается тем же видом; в базе — прежняя форма", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const created = await call<{ id: string }>("accounts.create", { bank: "Т-Банк копилка", country: "RU", purpose: "personal", kind: "savings", currencies: ["RUB"] });
  const closed = await call<{ kind: string; closedOn?: string }>("accounts.close", { id: created.id, closedOn: "2026-11-30" });
  assert.deepEqual([closed.kind, closed.closedOn], ["savings", "2026-11-30"]);
  const { accounts } = await call<{ accounts: { id: string; kind: string; closedOn?: string }[] }>("accounts.list");
  assert.deepEqual(accounts.filter(row => row.id === created.id).map(row => [row.kind, row.closedOn]), [["savings", "2026-11-30"]]);
  const stored = bb.storage.database().prepare("SELECT origin, body, requisites FROM ledger_owner_accounts WHERE id=?").get(created.id) as Record<string, string | null>;
  const body = JSON.parse(String(stored.body)) as { kind: string; closedOn: string };
  assert.deepEqual([stored.origin, body.kind, body.closedOn, stored.requisites, earlierKind.safeParse(body.kind).success], ["owner", "current", "2026-11-30", null, true]);
  // Reopened as it is shown: savings, without requisites.
  const reopened = await call<{ kind: string; closedOn?: string }>("accounts.update",
    { id: created.id, bank: "Т-Банк копилка", country: "RU", purpose: "personal", kind: "savings", currencies: ["RUB"] });
  assert.deepEqual([reopened.kind, reopened.closedOn], ["savings", undefined]);
});

// Review of small slice 16, item 1: the stored form of a closed current account without requisites and of a closed savings
// account is the same (build b8b826ae must read both). A closed account is savings only when the account journal says the
// owner made or saved it as savings; an earlier closed current account keeps its kind.
test("закрытый текущий счёт без реквизитов — прежний и новый — остаётся «текущим»; закрытый накопительный — «накопительным»", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  // Made by an earlier build: in the base as it is, no journal entry of a savings account.
  bb.storage.database().prepare("INSERT INTO ledger_owner_accounts (id, origin, body, requisites) VALUES (?, 'owner', ?, NULL)").run("acct-old",
    JSON.stringify({ id: "acct-old", bank: "Старый банк", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], closedOn: "2025-06-30" }));
  const made = await call<{ id: string; kind: string }>("accounts.create",
    { bank: "Закрытый банк", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], closedOn: "2025-12-31" });
  assert.equal(made.kind, "current");
  const savings = await call<{ id: string }>("accounts.create", { bank: "Т-Банк копилка", country: "RU", purpose: "personal", kind: "savings", currencies: ["RUB"] });
  await call("accounts.close", { id: savings.id, closedOn: "2026-11-30" });
  const { accounts } = await call<{ accounts: { id: string; kind: string }[] }>("accounts.list");
  const kinds = Object.fromEntries(accounts.filter(row => ["acct-old", made.id, savings.id].includes(row.id)).map(row => [row.id, row.kind]));
  assert.deepEqual(kinds, { "acct-old": "current", [made.id]: "current", [savings.id]: "savings" });
  assert.equal((await call<{ account: { kind: string } }>("accounts.get", { id: "acct-old" })).account.kind, "current");
});
