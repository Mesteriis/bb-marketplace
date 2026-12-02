import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { invoices } from "../billing/imported-fixture.ts";
import { openLedger } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

test("раздел «Счета» показывает общий архив при выбранном клиенте без договора", async t => {
  const { bb, rpc, post, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "archive-business", name: "Организация стенда" });
  await rpc("registry.add", { token, kind: "client", id: "archive-client", businessId: "archive-business", name: "Клиент без договора" });
  const insert = bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const record = Buffer.from("{}");
  for (const { metadata, pdf } of invoices) {
    insert.run("mactower", metadata.year, metadata.number, metadata.period, metadata.currency, metadata.minor,
      record, sha256(record), pdf, metadata.sha256);
  }

  const { page, errors } = await openLedger(t, { post, rpc });
  const button = name => page.getByRole("button", { name, exact: true });
  const originals = button("Открыть архивный оригинал");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await button("Войти").click();
  await button("Счета").click();
  await page.getByRole("heading", { name: "Общий архив MacTower", exact: true }).waitFor();
  await originals.nth(4).waitFor();
  assert.equal(await originals.count(), 5);

  await button("Клиенты").click();
  await page.locator("select").filter({ has: page.locator("option[value=archive-client]") }).selectOption("archive-client");
  await page.getByRole("heading", { name: "Клиент без договора", exact: true }).waitFor();
  await button("Счета").click();
  await page.getByText("Добавьте расчётный договор в реестре.", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Общий архив MacTower", exact: true }).waitFor();
  await originals.nth(4).waitFor();
  assert.equal(await originals.count(), 5);
  const pending = page.waitForEvent("download");
  await originals.first().click();
  assert.deepEqual(await readFile(await (await pending).path()), invoices[0].pdf);
  assert.deepEqual(errors, []);
});
