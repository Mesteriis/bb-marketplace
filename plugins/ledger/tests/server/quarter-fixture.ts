import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { calculation as calculationSchema } from "../../src/core/billing/contracts.ts";
import { calculateItq } from "../../src/core/billing/calculation.ts";
import { calendarWindow } from "../../src/core/time/calendar.ts";
import { setup } from "./fixture.ts";

export const scope = { projectId: "test-project", taxpayerId: "test-tax", year: 2026, quarter: 4 as const };
export const request = { ...scope, id: "quarter-first", accounts: [], questions: [] };

export async function quarterFixture(t: TestContext, { bindArchive = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "ledger-ready-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = join(directory, "config.json");
  const contract = { contractId: "itq", versionId: "v1", source: "Договор", eurSurcharge: "2",
    surchargeSource: "Договор", issuanceChannel: "accounting" };
  writeFileSync(config, JSON.stringify({
    archive: "test-archive", contractId: "itq", policies: [], jira: [], projectIds: [scope.projectId],
    billingProjectId: scope.projectId, tax: [],
  }), { mode: 0o600 });
  const host = await setup(t, directory, config);
  const token = await host.unlock();
  const add = (input: object) => host.rpc("registry.add", { token, ...input });
  await add({ kind: "business", id: "test-tax", name: "Synthetic company" });
  await add({ kind: "client", id: "customer", businessId: "test-tax", name: "Synthetic client" });
  await add({ kind: "contract", id: "itq", clientId: "customer", reference: "ITQ", ...(bindArchive ? { importedArchive: "test-archive" } : {}) });
  const storage = host.bb.storage.database();
  const billing = openBillingStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  });
  const pdf = Buffer.from("%PDF-1.7\nSynthetic issued invoice\n%%EOF\n");
  function close(month: string, version: number, contractId = "itq") {
    const day = `${month}-01`;
    const calculation = calculationSchema.parse(calculateItq({
      month, contract: { ...contract, contractId },
      calendar: { ...calendarWindow("month", day), totalSeconds: 3600, readyToClose: true,
        entries: [{
          day, seconds: 3600, startedAt: `${day}T08:00:00Z`, origin: "jira", state: "submitted",
          target: { projectId: scope.projectId, contractId, taskId: "TEST-1", jira: null },
          jira: { instance: "test", issueKey: "TEST-1" }, remoteId: "1", localId: null, needsReview: false,
        }] },
      fx: { status: "official", date: `${month}-28`, source: "Источник", calendarSource: "Календарь",
        baseCurrency: "RUB", rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } } },
      compensations: [],
    }, () => ({
      kind: "rate", id: "rate", contractId, projectId: scope.projectId, startsOn: day,
      endsBefore: null, currency: "RUB", unit: "hour", minor: String(290_000 + version * 100), source: "Ставка",
    })));
    return billing.close({ contractId, month, calculation, digest: sha256(JSON.stringify(calculation)),
      confirmationId: null, closedAt: `${month}-28T00:00:00Z`, closedBy: "ledger-owner" }, version - 1);
  }
  function attach(month: string, version: number, issuedOn: string) {
    return billing.attach({
      contractId: "itq", month, version, kind: "issued", number: "6",
      channel: "accounting", reference: "synthetic", name: "original.pdf", issuedOn,
    }, pdf, "ledger-owner", `${issuedOn}T00:00:00.000Z`);
  }
  return { ...host, token, close, attach, pdf };
}
