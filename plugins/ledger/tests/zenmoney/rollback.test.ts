// Small slice 13, review 1, findings 1–2: a base the new build ran on stays readable by the installed build 83de1809. The
// state row gets no new field (the way of connection comes from the Vault's token), and a question «в выписке нет» is a
// problem of the earlier form exactly. Synthetic data, a fake Vault and ZenMoney only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import plugin from "../../server.ts";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
// The state row and a problem's body as build 83de1809 reads them (strict: an unknown field fails).
const earlierState = z.strictObject({ serverTimestamp: z.int().nonnegative(), configured: z.boolean(), connected: z.boolean(), needsReconnect: z.boolean(),
  lastSyncAt: z.iso.datetime().nullable(), lastError: z.string().max(500).nullable(),
  problems: z.array(z.strictObject({ key: z.string().max(200), text: z.string().max(300) })).max(50), redirectUri: z.string().max(500).nullable() });
const earlierProblem = z.strictObject({ kind: z.literal("problem"), reason: z.string().max(500), account: z.string().nullable(), changed: z.number().int(),
  dismissed: z.boolean().optional() });

test("строка состояния: старт новой сборки её не меняет; после подключения по OAuth и готовым токеном она в прежней форме", async t => {
  const env = await zenmoneyServer(t);
  await env.call("zenmoney.setRedirect", { redirectUri: "https://example.invalid/zm/callback" });
  const row = () => String(env.db.prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value);
  const before = row();
  const again = await env.harness.lifecycle.reload(next => plugin(next));
  const after = String((again.bb.storage.database() as never as { prepare(sql: string): { get(): { value: unknown } | undefined } })
    .prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value);
  // Was: «"method":null» appended at the start.
  assert.equal(after, before);
  assert.equal(earlierState.safeParse(JSON.parse(after)).success, true);
});

test("подключение по OAuth и готовым токеном: строка состояния в прежней форме; способ виден по токену в Vault", async t => {
  const env = await zenmoneyServer(t);
  const row = () => JSON.parse(String(env.db.prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value));
  await env.connect();
  assert.equal(earlierState.safeParse(row()).success, true);
  assert.equal((await env.call<{ status: { method: string | null } }>("zenmoney.view")).status.method, "oauth");
  await env.call("zenmoney.connectToken", { accessToken: env.zm.personalToken() });
  assert.equal(earlierState.safeParse(row()).success, true);
  assert.equal((await env.call<{ status: { method: string | null } }>("zenmoney.view")).status.method, "token");
  await env.call("zenmoney.disconnect");
  assert.equal(earlierState.safeParse(row()).success, true);
  assert.equal((await env.call<{ status: { method: string | null } }>("zenmoney.view")).status.method, null);
});

test("вопрос «в выписке нет» хранится как прежний problem: прежняя схема принимает тело целиком", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const content = ["id,date,amount,currency,description", "r1,2026-11-20,-4.00,EUR,KIOSKO"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 7.77, payee: "Farmacia" });
  await env.call("zenmoney.sync");
  const rows = env.db.prepare("SELECT key, kind, body FROM ledger_zenmoney_decisions").all();
  assert.deepEqual(rows.map(row => [row.key, row.kind]), [[tx("1"), "problem"]]);
  // Was: «missing» and «planned» in the body — build 83de1809 refused it and fell on «zenmoney.view».
  assert.equal(earlierProblem.safeParse(JSON.parse(String(rows[0]!.body))).success, true);
  const { decisions } = await env.call<{ decisions: { kind: string; planned: { date: string } | null }[] }>("zenmoney.view");
  assert.deepEqual(decisions.map(row => [row.kind, row.planned?.date]), [["missing", "2026-11-03"]]);
  await env.call("zenmoney.resolve", { key: tx("1"), action: "separate" });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), [`zm:${tx("1")}`, "r1"]);
});
