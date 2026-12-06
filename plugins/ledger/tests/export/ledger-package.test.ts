// The quarter's package through export.issueQuarter on a config with a contract (review of the K1 audit, 6): Ledger
// invoices and their rectifying invoices reach the XLSX and the ZIP with their PDFs, in the period 303/349 give them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { quarterFixture, request as quarterRequest } from "../server/quarter-fixture.ts";

test("проверка 6: export.issueQuarter целиком — счёт ITQ/2026/1 (1 000 €) и исправление ITQ/2026/R/1 (−45,32 €) в XLSX и ZIP с PDF", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T10:00:00Z") });
  const { rpc, token } = await quarterFixture(t);
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  await call("registry.update", { kind: "business", id: "test-tax", name: "Synthetic company", taxId: "X1234567L", address: "Calle Sintética 1, València" });
  await call("registry.update", { kind: "client", id: "customer", businessId: "test-tax", name: "Synthetic client", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business", address: "Musterstraße 1, 10115 Berlin" });
  await call("registry.add", { kind: "project", id: quarterRequest.projectId, clientId: "customer", name: "Synthetic project", jiraInstance: "stub", jiraProjectKey: "TEST" });
  await call("registry.setSettlement", { clientId: "customer", contractId: "itq", accountId: "business-bank", currency: "EUR", contour: "autonomo" });
  const series = { contractId: "itq", code: "ITQ", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "customer", contractId: "itq", issuedOn: "2026-12-01",
    period: null, currency: "EUR", note: "", lines: [{ description: "Servicios", minor: "100000", vat: "client" }] } });
  const id = draft.id.slice("manual:".length);
  const invoice = await call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });
  const input = { id, on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor: "-4532" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  assert.equal(invoice.reference, "ITQ/2026/1");
  await call("export.issueQuarter", { ...quarterRequest, accounts: [] });
  const read = async (format: "xlsx" | "zip") => Buffer.from((await call("export.readQuarter", { id: quarterRequest.id, format })).contentBase64, "base64");
  const directory = mkdtempSync(join(tmpdir(), "ledger-package-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const unpack = (name: string, bytes: Uint8Array) => {
    const file = join(directory, name);
    writeFileSync(file, bytes);
    execFileSync("unzip", ["-tq", file]);
    return { names: () => execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n"), read: (entry: string) => execFileSync("unzip", ["-p", file, entry]) };
  };
  const zip = unpack("package.zip", await read("zip"));
  const xlsx = unpack("package.xlsx", await read("xlsx"));
  assert.deepEqual(zip.read("gestoria.xlsx"), await read("xlsx"));
  // «Ingresos»: number, document date, operation date, currency, amount, base — and the original's path in the ZIP.
  const rows = [...xlsx.read("xl/worksheets/sheet1.xml").toString().matchAll(/<row r="(\d+)">(.*?)<\/row>/gu)].slice(1).map(([, , row]) => {
    const cells = Object.fromEntries([...row.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/gu)]
      .map(([, column, text, value]) => [column, text ?? value]));
    return [cells.B, cells.D, cells.E, cells.F, cells.G, cells.H, cells.S];
  });
  assert.deepEqual(rows.map(row => row.slice(0, 6)), [
    ["ITQ/2026/1", "2026-12-01", "2026-12-01", "EUR", "100000", "100000"],
    ["ITQ/2026/R/1", "2026-12-21", "2026-12-21", "EUR", "-4532", "-4532"],
  ]);
  const names = zip.names();
  for (const row of rows) assert.ok(names.includes(row[6]!), `в ZIP нет ${row[6]}`);
  assert.equal(names.filter(name => name.startsWith("originales/")).length, 2);
});
