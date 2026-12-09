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
