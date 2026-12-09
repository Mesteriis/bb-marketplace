// K3d-2/3, the stop (spec §7.3): a copy restored without the rows a start writes — the closed years' snapshots
// (`fixClosedInputs`) and the filed 130's rows (`freezeFiled("migration")`), as a copy of the layout before a16f58ec has
// them — gives the two former definitions different answers until the next start: IRPF reads the flag and the archive,
// «Периоды» read the rows. Today's answers, literally; K3d-2/3 wait for the owner's choice. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { levelStates, thresholdClosed } from "../../src/core/periods/state.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("восстановление копии без строк закрытого года и подачи 130: IRPF — закрыт и подан, «Периоды» — открыты (до перезапуска)", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await s.call("irpf.saveSettings", { ...defaultSettings(2025), closed: true });
  const copy = decode(capture(s.bb.storage.database() as unknown as ImportDatabase, new Date().toISOString(), 1e9));
  assert.deepEqual([copy.tables.ledger_irpf_closed_years?.length, copy.tables.ledger_filed_periods?.length], [1, 1]);
  copy.tables.ledger_irpf_closed_years = [];
  copy.tables.ledger_filed_periods = [];

  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  const db = host.bb.storage.database() as unknown as ImportDatabase;
  restore(db, copy);
  const sources = stateSources(db);
  // IRPF: the year 2025 closed by its flag, 130 II filed by the archive.
  assert.equal((await call("irpf.rules")).closedThrough, "2026-06-30");
  await assert.rejects(call("irpf.saveSettings", { ...defaultSettings(2025), withholdingMinor: "1000", closed: true }), { message: /^2025 год закрыт: /u });
  // «Периоды»: neither the year nor the quarter by the rows; the closed date by the archive only.
  assert.deepEqual([levelStates(sources, 2025, 4).year, levelStates(sources, 2026, 2).quarter, sources.filings.filter(row => row.model === "130").length],
    ["open", "open", 0]);
  assert.equal(thresholdClosed(sources), "2026-06-30");
  assert.equal(thresholdClosed({ archive: [], closedYears: sources.closedYears }), null);
});
