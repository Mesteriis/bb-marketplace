import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { quarterRpcSchemas } from "../../src/core/export/model.ts";
import { createBackupVault } from "../../src/adapters/bb/backup-vault/index.ts";
import { createLedgerBackup } from "../../src/adapters/bb/backup/index.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";
import { quarterFixture, request } from "../server/quarter-fixture.ts";

const owner = { id: "owner", role: "owner" } as const;
const scope = { clientId: "client", contractId: "employment" };
const input = { ...scope, id: "october", type: "payslip", year: 2026, month: 10,
  name: "synthetic.pdf", contentType: "application/pdf", contentBase64: "aGVsbG8=" };
const digest = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const token = await unlock();
  const call = (method: string, value: object) => rpc("registry." + method, { ...value, token });
  return { db, token, call, rpc };
}

async function seed({ call }: Awaited<ReturnType<typeof profile>>) {
  await call("add", { kind: "business", id: "business", name: "Учебная организация" });
  await call("add", { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" });
  await call("add", { kind: "client", id: "other", businessId: "business", name: "Другой клиент" });
  await call("add", { kind: "contract", id: "employment", clientId: "client", reference: "T-1" });
  await call("add", { kind: "contract", id: "autonomo", clientId: "client", reference: "A-1" });
  await call("setSettlement", { ...scope, contour: "employment", currency: "RUB", accountId: "employment-account" });
  await call("setSettlement", { ...scope, contractId: "autonomo", contour: "autonomo", currency: "EUR", accountId: "autonomo-account" });
}

test("документы выдаются владельцу по клиенту, договору и контуру", async t => {
  const source = await profile(t);
  await seed(source);
  const { call, rpc, token } = source;
  const upload = (value: object) => call("employment.upload", value);
  await assert.rejects(upload({ ...input, clientId: "other" }), { code: "invalid" });
  await assert.rejects(upload({ ...input, contractId: "autonomo" }), { code: "forbidden" });
  await assert.rejects(upload({ ...input, month: 13 }), { code: "invalid" });
  await assert.rejects(upload({ ...input, type: "taxCertificate" }), { code: "invalid" });
  const first = await upload(input);
  const second = await upload({ ...input, id: "october-v2", contentBase64: "d29ybGQ=" });
  await assert.rejects(upload({ ...input, year: 0 }), { code: "invalid" });
  const { month, ...annual } = input;
  const certificate = await upload({ ...annual, id: "annual", type: "taxCertificate" });
  assert.deepEqual(await call("employment.list", { clientId: "client", type: "payslip", year: 2026, limit: 1 }),
    { items: [first], next: 8 });
  assert.deepEqual(await call("employment.list", { clientId: "client", type: "payslip", after: 8 }),
    { items: [second], next: null });
  assert.deepEqual(await call("employment.list", { clientId: "client", type: "taxCertificate" }),
    { items: [certificate], next: null });
  assert.deepEqual(await call("employment.list", { clientId: "other" }), { items: [], next: null });
  await assert.rejects(upload({ ...input, contentBase64: "d29ybGQ=" }), { code: "conflict" });
  const file = { ...scope, id: input.id };
  assert.deepEqual(await call("employment.file", file), { contentBase64: "aGVsbG8=" });
  await assert.rejects(call("employment.file", { ...file, contractId: "autonomo" }), { code: "not_found" });
  await assert.rejects(call("employment.file", { ...file, clientId: "other" }), { code: "not_found" });
  await assert.rejects(call("file", { id: input.id }), { code: "not_found" });
  await assert.rejects(call("list", { kind: "employmentDocument" }), { code: "invalid" });
  await assert.rejects(rpc("registry.employment.file", file), { code: "forbidden" });
  await assert.rejects(rpc("registry.employment.file", { token, ...file }, {
    experimental_caller: { kind: "plugin", pluginId: "synthetic-plugin" },
  }), { code: "forbidden" });
  await call("setSettlement", { ...scope, contour: "autonomo", currency: "RUB", accountId: "employment-account" });
  await assert.rejects(call("employment.file", file), { code: "forbidden" });
  assert.deepEqual(await call("employment.list", { clientId: "client" }), { items: [], next: null });
});

test("оригиналы и метаданные восстанавливаются из зашифрованной копии с тем же SHA-256", async t => {
  const source = await profile(t);
  const target = await profile(t);
  const legacyTarget = await profile(t);
  await seed(source);
  const directory = mkdtempSync(join(tmpdir(), "ledger-employment-"));
  const gitDir = join(directory, "backup.git");
  execFileSync("git", ["init", "-q", "--bare", gitDir]);
  const key = randomBytes(32);
  t.after(() => { key.fill(0); rmSync(directory, { recursive: true, force: true }); });
  const backups = [source, target, legacyTarget].map(({ db }) => createLedgerBackup({ db, gitDir, readKey: () => key }));
  const [backup, restore, legacyRestore] = backups;
  t.after(() => backups.forEach(service => service.close()));
  const old = await backup.save(owner);
  assert.equal(old.state, "saved");
  const document = await source.call("employment.upload", input);
  assert.equal((document as { sha256: string }).sha256, digest);
  const second = await source.call("employment.upload", { ...input, id: "october-v2", contentBase64: "d29ybGQ=" });
  const saved = await backup.save(owner);
  assert.equal(saved.state, "saved");
  const vault = createBackupVault({ gitDir });
  const clean = Buffer.from(await vault.restore(saved.snapshotId, key)).toString("utf8");
  for (const corrupt of ["original", "client"] as const) {
    const snapshot = JSON.parse(clean);
    if (corrupt === "original") {
      snapshot.tables.ledger_registry_files.find(([id]: string[]) => id === input.id)[1] = { base64: "d29ybGQ=" };
    } else {
      const row = snapshot.tables.ledger_registry_records.find((entry: unknown[]) => entry[2] === input.id &&
        entry[1] === "employmentDocument");
      row[3] = JSON.stringify({ ...JSON.parse(row[3]), clientId: "other" });
    }
    const snapshotId = randomUUID();
    await vault.write(snapshotId, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(restore.preview(owner, snapshotId), /целостность/u);
    await assert.rejects(restore.restore(owner, snapshotId), /целостность/u);
  }
  await legacyRestore.restore(owner, old.snapshotId);
  assert.deepEqual(await legacyTarget.call("employment.list", { clientId: "client" }), { items: [], next: null });
  assert.equal((await restore.preview(owner, saved.snapshotId)).counts.ledger_registry_files, 2);
  await restore.restore(owner, saved.snapshotId);
  assert.deepEqual(await target.call("employment.list", { clientId: "client" }), { items: [document, second], next: null });
  assert.deepEqual(await target.call("employment.file", { ...scope, id: "october" }), { contentBase64: "aGVsbG8=" });
  assert.deepEqual(await target.call("employment.file", { ...scope, id: "october-v2" }), { contentBase64: "d29ybGQ=" });
  target.db.exec("UPDATE ledger_registry_files SET content=X'776F726C64' WHERE id='october'");
  await assert.rejects(target.call("employment.file", { ...scope, id: "october" }), { code: "handler_error" });
  assert.equal((await restore.save(owner)).state, "failed");
});

test("отчёты, архив AEAT и выданный квартальный ZIP исключают трудовые документы", async t => {
  const { rpc, token, close, attach } = await quarterFixture(t);
  const call = (method: string, value: object = {}) => rpc(method, { ...value, token });
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  const employment = { clientId: "customer", contractId: "work" };
  await call("registry.add", { kind: "contract", clientId: employment.clientId, id: employment.contractId, reference: "T-1" });
  await call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "synthetic-account" });
  const before = await call("workspace.reporting");
  await call("registry.employment.upload", {
    ...input, ...employment, month: 11, name: "synthetic-payslip.pdf",
  });
  assert.deepEqual(await call("workspace.reporting"), before);
  assert.deepEqual(await call("taxArchive.list", { kind: "document" }), { items: [], next: null });
  assert.equal(await call("taxArchive.get", { id: input.id }), null);
  await call("export.issueQuarter", request);
  const result = quarterRpcSchemas["export.readQuarter"].output.parse(
    await call("export.readQuarter", { id: request.id, format: "zip" }),
  );
  assert.ok(result);
  const directory = mkdtempSync(join(tmpdir(), "ledger-employment-export-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "quarter.zip");
  writeFileSync(file, Buffer.from(result.contentBase64, "base64"));
  const names = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n");
  assert.equal(names.length, 3);
  assert.match(names[2], /^originales\/income-[a-f0-9]{64}\.pdf$/u);
  const { documents } = JSON.parse(execFileSync("unzip", ["-p", file, "manifest.json"], { encoding: "utf8" }));
  assert.deepEqual(documents.map(({ kind, name }: { kind: string; name: string }) => ({ kind, name })),
    [{ kind: "income", name: "original.pdf" }]);
});
