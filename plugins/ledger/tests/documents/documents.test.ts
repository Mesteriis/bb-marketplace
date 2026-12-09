import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { writeZip } from "../../src/adapters/bb/export/zip.ts";
import { openDocumentStore } from "../../src/adapters/bb/documents/store.ts";
import { setup } from "../server/fixture.ts";

const pdf = "JVBERi0xLjQKJXRlc3QK";
const input = { id: "reminder-1", title: "Напоминание об оплате 1", type: "reminder",
  date: "2026-10-26", counterparty: "Бухгалтерия", note: "Срок в ноябре",
  name: "Письмо 1.pdf", contentBase64: pdf };

test("архив доступен владельцу и сохраняет файл при закрытии документа", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (action: string, value: object = {}) => rpc(`documents.${action}`, { token, ...value });
  await assert.rejects(rpc("documents.list", {}), { code: "forbidden" });
  const added = await call("add", input) as { bytes: number; closedAt: string | null; contentType: string; name: string };
  assert.equal(added.bytes, 15);
  assert.equal(added.closedAt, null);
  assert.equal(added.contentType, "application/pdf");
  assert.equal(added.name, "Письмо 1.pdf");
  assert.equal("contentBase64" in added, false);
  assert.deepEqual(await call("file", { id: "reminder-1" }), { contentBase64: pdf });
  for (const query of ["поминание", "БУХГАЛТЕР", "НОЯБРЕ"]) {
    assert.deepEqual(await call("list", { query }), { items: [added], next: null });
  }
  assert.deepEqual(await call("list", { query: "договор" }), { items: [], next: null });
  await assert.rejects(call("add", input), { code: "conflict" });
  await assert.rejects(call("add", { ...input, id: "exe", name: "a.pdf", contentBase64: "TVo=" }), { code: "invalid" });
  const closed = await call("close", { id: "reminder-1" }) as { closedAt: string };
  assert.match(closed.closedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(await call("close", { id: "reminder-1" }), closed);
  await assert.rejects(call("close", { id: "missing" }), { code: "not_found" });
  assert.deepEqual(await call("list"), { items: [], next: null });
  assert.deepEqual(await call("list", { includeClosed: true }), { items: [closed], next: null });
  assert.deepEqual(await call("file", { id: "reminder-1" }), { contentBase64: pdf });
  bb.storage.database().exec("UPDATE ledger_documents SET bytes = zeroblob(15)");
  await assert.rejects(call("file", { id: "reminder-1" }), { code: "invalid" });
});

test("формат DOCX определяется по записи ZIP и размер ограничен 5 МиБ", async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const add = (value: object) => rpc("documents.add", { token, ...input, ...value });
  const zip = (path: string) => writeZip([{ path, bytes: Buffer.from("<document/>") }]).toString("base64");
  await assert.rejects(add({ id: "zip", name: "file.docx", contentBase64: zip("other.xml") }), { code: "invalid" });
  const word = await add({ id: "word", name: "original", contentBase64: zip("word/document.xml") }) as { contentType: string };
  assert.equal(word.contentType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const file = Buffer.alloc(5242881);
  file.write("%PDF-");
  await assert.rejects(add({ id: "large", contentBase64: file.toString("base64") }));
  const limited = await add({ id: "limit", contentBase64: file.subarray(0, 5242880).toString("base64") }) as { bytes: number };
  assert.equal(limited.bytes, 5242880);
});

test("поиск возвращает курсор по отфильтрованным документам", async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (action: string, value: object = {}) => rpc(`documents.${action}`, { token, ...value });
  for (let index = 0; index < 103; index++) {
    await call("add", { ...input, id: `doc-${String(index).padStart(3, "0")}`,
      title: index % 2 === 0 ? "Напоминание" : "Письмо" });
  }
  await call("close", { id: "doc-002" });
  const first = await call("list", { query: "ПОМИНАНИЕ" }) as { items: { id: string }[]; next: string };
  assert.equal(first.items.length, 50);
  assert.equal(first.items[1].id, "doc-004");
  assert.equal(first.next, "doc-100");
  const second = await call("list", { query: "ПОМИНАНИЕ", after: first.next }) as typeof first;
  assert.deepEqual(second.items.map(item => item.id), ["doc-102"]);
  assert.equal(second.next, null);
});

test("старый и новый снимки восстанавливаются в отдельный профиль", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const storage = bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const old = decode(readFileSync(new URL("../accounting-context/snapshot-before-non-invoice.json", import.meta.url)));
  const target = new DatabaseSync(":memory:");
  const fresh = new DatabaseSync(":memory:");
  t.after(() => { target.close(); fresh.close(); });
  assert.equal(initializeBackupProfile(source, target), false);
  target.exec("DROP TABLE ledger_documents");
  assert.equal(initializeBackupProfile(source, target), false);
  assert.equal(preview(source, old).ledger_documents, 0);
  await restore(target, old);
  assert.deepEqual(openDocumentStore(target).list({}), { items: [], next: null });
  assert.equal(target.prepare("SELECT minor FROM ledger_bank_operations WHERE id='addressed-later'").get()?.minor, "123");

  const added = await rpc("documents.add", { token: await unlock(), ...input });
  const snapshot = decode(capture(source, "2026-10-26T00:00:00Z", 5_000_000));
  assert.equal(preview(source, snapshot).ledger_documents, 1);
  const corrupted = structuredClone(snapshot);
  corrupted.tables.ledger_documents[0][2] = { base64: "AAAAAAAAAAAAAAAAAAAA" };
  assert.throws(() => preview(source, corrupted), /целостност/u);
  assert.equal(initializeBackupProfile(source, fresh), false);
  await restore(fresh, snapshot);
  const restored = openDocumentStore(fresh);
  assert.deepEqual(restored.list({}), { items: [added], next: null });
  assert.equal(restored.file("reminder-1"), pdf);
});

test("снимок 08ccf471 восстанавливает общий расход и пустой архив документов", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const snapshot = decode(readFileSync(new URL("./snapshot-before-documents.json", import.meta.url)));
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());

  assert.equal(initializeBackupProfile(source, target), false);
  await restore(target, snapshot);
  const expenses = target.prepare("SELECT details FROM ledger_expenses WHERE project_id=? ORDER BY id").all("_general");
  assert.deepEqual(expenses.map(row => JSON.parse(String(row.details))), [{
    projectId: "_general", id: "fixture-general-expense", supplier: "Учебная бухгалтерия",
    category: "accountant", date: "2026-10-31", minor: "121", currency: "EUR", basis: "Синтетический расход",
    vat: { baseMinor: "100", rate: "21", vatMinor: "21" },
  }]);
  assert.equal(target.prepare("SELECT count(*) AS total FROM ledger_documents").get()?.total, 0);
});
