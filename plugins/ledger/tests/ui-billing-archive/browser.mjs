// The «Счета» section of the real app with the MacTower archive (rewritten in small slice 11: since 1d8e94df the archive is
// rows of the year's table, not a heading of its own). Without a client chosen the year's table holds the unassigned
// archive, «Открыть» downloads the original byte for byte, the year switches; a client chosen without a contract gets the
// section's own refusal. Synthetic data only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { invoices } from "../billing/imported-fixture.ts";
import { openLedger } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

test("раздел «Счета»: архив MacTower — строки таблицы года, оригинал скачивается; клиент без договора — отказ раздела", async t => {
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

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-08T10:00:00Z" });
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await button("Войти").click();
  await button("Счета").click();
  const year = name => page.getByRole("table", { name: `Счета за ${name} год` });
  await year(2026).waitFor();
  const rowsOf = name => year(name).locator("tbody").first().locator("tr");
  const cells = name => rowsOf(name).evaluateAll(list => list.map(row => [...row.cells].slice(0, 6).map(cell => cell.textContent)));
  assert.deepEqual(await cells(2026), [
    ["Октябрь 2026", "5", "—", "7 175,00 €", "Архив MacTower", "MacTower"],
    ["Сентябрь 2026", "3", "—", "220,00 £", "Архив MacTower", "MacTower"],
    ["Сентябрь 2026", "2", "—", "110,00 €", "Архив MacTower", "MacTower"],
  ]);
  await page.getByText("Исходящие счета появятся после выбора договора autónomo в строке над разделом.", { exact: true }).waitFor();
  const pending = page.waitForEvent("download");
  await rowsOf(2026).first().getByRole("button", { name: /^Открыть:/ }).click();
  const download = await pending;
  assert.equal(download.suggestedFilename(), "invoice-2026-5.pdf");
  assert.deepEqual(await readFile(await download.path()), invoices[0].pdf);
  await button("Предыдущий год").click();
  await year(2025).waitFor();
  assert.deepEqual((await cells(2025)).map(row => row.slice(0, 2)), [["Ноябрь 2025", "5"], ["Февраль 2025", "1"]]);

  await page.locator("#body").getByRole("combobox", { name: "Клиент", exact: true }).selectOption("archive-client");
  await page.getByText("Выберите клиента и договор.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("table", { name: /^Счета за / }).count(), 0);
  assert.deepEqual(errors, []);
});
