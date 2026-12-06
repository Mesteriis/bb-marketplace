// Review 2 of the installed fixes in Chromium against the real server: a tax that «требует сверки» in «Бюджет» — the
// owner chooses the debit that paid it, says «не оплачено» for the other, and takes that word back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };

test("бюджет: два 303 по 210 € и одно списание — оба «требуют сверки»; выбор списания для II, «не оплачено» для III и отмена", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-06', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 8, '2026-09', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  const { id } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa });
  const content = "id,date,amount,currency,description\nt1,2026-10-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await host.post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post: host.post, rpc: host.rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "Бюджет", exact: true }).click();
  const spain = body.getByRole("region", { name: "Испания · EUR" });
  const second = spain.getByRole("group", { name: "Что оплатило: Модель 303 · II квартал 2026" });
  const third = spain.getByRole("group", { name: "Что оплатило: Модель 303 · III квартал 2026" });
  await second.waitFor();
  await third.waitFor();
  assert.equal(await second.getByRole("button", { name: "Это оплата" }).isDisabled(), true);
  if (process.env.LEDGER_SHOTS) await spain.screenshot({ path: `${process.env.LEDGER_SHOTS}/review-before.png` });
  await second.getByRole("checkbox", { name: /Списание 210,00\s€ от 18\.10\.2026/u }).check();
  await second.getByRole("button", { name: "Это оплата" }).click();
  // II paid by the owner's word: it leaves today's month; III is a debt with no candidate left.
  await second.waitFor({ state: "detached" });
  await third.waitFor({ state: "detached" });
  const row = spain.locator('[data-status="overdue"]').filter({ hasText: "Модель 303 · III квартал 2026" });
  await row.waitFor();
  await row.getByRole("button", { name: "Не оплачено" }).count().then(count => assert.equal(count, 0));
  const links = () => db.prepare("SELECT obligation, body FROM ledger_tax_payment_links ORDER BY obligation").all()
    .map(item => [item.obligation, JSON.parse(item.body)]);
  assert.deepEqual(links(), [["303:2026:2", { obligation: "303:2026:2", debits: [{ account: id, id: "t1" }] }]]);
  assert.deepEqual(errors, []);
});

test("бюджет: «не оплачено» по сроку «требует сверки» и «Отменить решение» возвращают выбор", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  host.bb.storage.database().prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 8, '2026-09', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  const { id } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa });
  // 250 € in the III quarter's window: above the 210 € estimate — «требует сверки».
  const content = "id,date,amount,currency,description\nt1,2026-10-19,-250.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await host.post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post: host.post, rpc: host.rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "Бюджет", exact: true }).click();
  const spain = body.getByRole("region", { name: "Испания · EUR" });
  const choose = spain.getByRole("group", { name: "Что оплатило: Модель 303 · III квартал 2026" });
  await choose.getByRole("button", { name: "Не оплачено" }).click();
  const word = spain.getByRole("group", { name: "Слово владельца: Модель 303 · III квартал 2026" });
  await word.getByText("Ваше решение: не оплачено.").waitFor();
  assert.equal(await spain.locator('[data-status="overdue"]').filter({ hasText: "Модель 303 · III квартал 2026" }).count(), 1);
  if (process.env.LEDGER_SHOTS) await spain.screenshot({ path: `${process.env.LEDGER_SHOTS}/review-unpaid.png` });
  await word.getByRole("button", { name: "Отменить решение" }).click();
  await choose.waitFor();
  assert.equal(await spain.locator('[data-status="review"]').filter({ hasText: "Модель 303 · III квартал 2026" }).count(), 1);
  assert.deepEqual(errors, []);
});
