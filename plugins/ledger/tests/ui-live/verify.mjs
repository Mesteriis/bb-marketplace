// Background changes on the open screen (docs/specs/2026-12-12-speed-and-background-design.md, P2) on the
// native-workspace stand (variables: tests/native-workspace/README.md). BB's signal «ledger:data» is given through the
// stand's host, as BB delivers it: a screen that only reads («Конверты») reads again without leaving the screen blank,
// a burst of signals is one more read, a connection that came back is a signal too, a neighbour's changed sum is
// marked, and a screen with forms («Банковские счета») is not read again — only its neighbours are. That a schedule
// publishes the signal is checked on the real server in tests/background/server.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const nb = " ";
const now = "2026-12-03T10:00:00Z";
const total = minor => ({ region: "ES", currency: "EUR", sphere: "personal", minor, count: 1, reimbursableMinor: "0" });

test("фоновые изменения на открытом экране", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "biz", name: "Synthetic Autónomo" });
  await post("/owner/revoke", token);
  const stand = { totals: [total("2000")], held: null };
  const respond = async (method, value) => {
    if (method === "cashflow.view" && stand.held) await stand.held;
    return method === "subscriptions.list" ? { ...value, upcoming: { ...value.upcoming, totals: stand.totals } } : value;
  };
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: now, respond }, workspacePath);
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const reads = method => calls.log.filter(call => call.method === method).length;
  const signal = source => page.evaluate(name => window.ledgerRealtime.emit("ledger:data", { source: name, at: "2026-12-03T10:00:00.000Z" }), source);
  /** Waits until `method` has been read `count` times, then that it is not read once more. */
  const settled = async (method, count) => {
    for (let step = 0; step < 60 && reads(method) < count; step++) await page.waitForTimeout(50);
    await page.waitForTimeout(600);
    assert.equal(reads(method), count, method);
  };

  // 1. «Конверты» only reads: a signal reads it again, and what is on screen stays in place meanwhile.
  await openSection(page, "Конверты");
  await sectionShown(page, "Конверты");
  // «Обзор», opened first, read the cashflow too: the count goes from what has been read by now.
  await page.waitForTimeout(800);
  const base = reads("cashflow.view");
  await page.evaluate(() => { document.querySelector(".ledger-page-content > *").dataset.kept = "yes"; });
  await signal("zenmoney-sync");
  await settled("cashflow.view", base + 1);
  assert.equal(await page.evaluate(() => document.querySelector(".ledger-page-content > *").dataset.kept), "yes");
  assert.equal(await page.getByText("Загрузка…").count(), 0);

  // 2. A burst within two seconds: one read at once and one more when the two seconds end — not four.
  // The first signal's two seconds have passed: the burst starts its own.
  await page.waitForTimeout(2100);
  for (const source of ["cbr-eur-rates", "ecb-rates", "zenmoney-sync", "contract-review"]) await signal(source);
  await settled("cashflow.view", base + 2);
  await page.waitForTimeout(2100);
  await settled("cashflow.view", base + 3);

  // 3. A connection that came back may have missed a signal: read again. The first connection was not a return.
  await page.evaluate(() => window.ledgerRealtime.connection("reconnecting"));
  await page.waitForTimeout(300);
  assert.equal(reads("cashflow.view"), base + 3);
  await page.evaluate(() => window.ledgerRealtime.connection("connected"));
  await settled("cashflow.view", base + 4);

  // 4. «Банковские счета» has forms: the screen itself is not read again; its neighbours are, and a sum that changed
  // under the owner's eyes is marked.
  await page.waitForTimeout(2100);
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  const near = page.getByRole("region", { name: "Рядом: Подписки" });
  await near.locator(".ledger-near-value").getByText(`20,00${nb}€`).waitFor();
  await page.waitForTimeout(700);
  const before = { accounts: reads("accounts.list"), subscriptions: reads("subscriptions.list") };
  stand.totals = [total("3500")];
  await signal("zenmoney-sync");
  await near.locator(".ledger-near-value[data-changed]").waitFor();
  assert.equal(await near.locator(".ledger-near-value").textContent(), `35,00${nb}€`);
  await settled("subscriptions.list", before.subscriptions + 1);
  assert.equal(reads("accounts.list"), before.accounts);

  // 5. A signal that comes while a screen's first read still runs starts no second read, and the screen comes when
  // that read is answered (a second read that failed would otherwise leave «Загрузка…» for good).
  let release;
  stand.held = new Promise(done => { release = done; });
  const first = reads("cashflow.view");
  await openSection(page, "Конверты");
  for (let step = 0; step < 60 && reads("cashflow.view") === first; step++) await page.waitForTimeout(50);
  // The screen's own reads have started (it reads the cashflow for more than one of its parts) and wait for the answer.
  await page.waitForTimeout(2100);
  const opened = reads("cashflow.view");
  assert.ok(opened > first);
  await signal("zenmoney-sync");
  await page.waitForTimeout(500);
  assert.equal(reads("cashflow.view"), opened, "сигнал во время первого чтения не начинает второго");
  release();
  stand.held = null;
  await sectionShown(page, "Конверты");
  await page.locator(".ledger-page-content").getByText("Загрузка…").waitFor({ state: "detached" });

  // 6. Left alone, nothing is read: no signal, no read.
  await page.waitForTimeout(2100);
  const quiet = calls.protected;
  await page.waitForTimeout(1500);
  assert.equal(calls.protected, quiet);
  assert.deepEqual(errors, []);
});
