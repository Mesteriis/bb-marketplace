// K3d-3 (spec §7.3, Н2): «130 подана» is one function — the filed 130's rows (`filed130Quarters`) — for IRPF (the closed
// date, the reopening's release, `declared130` of the estimate of 100) and «Периоды» (`stateSources`). Since K3d-6a the rows
// are written in the declaration's own transaction; the declaration about to enter it counts as filed while it is counted
// and while its transaction freezes the write-offs. They agree at every border. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { levelStates, thresholdClosed } from "../../src/core/periods/state.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K3d-3: «130 подана» читают одной функцией — `filed130Quarters` — IRPF и «Периоды»", () => {
  const service = readFileSync(new URL("../../src/adapters/bb/irpf/service.ts", import.meta.url), "utf8");
  const sources = readFileSync(new URL("../../src/adapters/bb/periods/state-sources.ts", import.meta.url), "utf8");
  // K3d-3: the closed date and declared130; K3d-5: the books' filed 130, the target's set and model 100's «130 of the year filed».
  assert.equal((service.match(/filed130Quarters\(db\)/gu) ?? []).length, 5);
  assert.equal(/row\.model === "130" && row\.year === year && row\.quarter \? \[row\.quarter\]/u.test(service), false);
  assert.equal(/filed130Quarters\(db\)/u.test(sources), true);
});

test("K3d-3: IRPF и «Периоды» согласны о поданной 130 — 303 записан без архива, 130 в архиве, год закрыт и переоткрыт", async t => {
  const s = await settlementStand(t, [], "2026-04-10T10:00:00Z");
  const db = () => s.bb.storage.database() as unknown as ImportDatabase;
  const both = async (quarter: number) => [(await s.call("irpf.rules")).closedThrough, thresholdClosed(stateSources(db())),
    levelStates(stateSources(db()), 2026, quarter).quarter, stateSources(db()).filings.filter(row => row.model === "130").length,
    (await s.call("irpf.annual", { year: 2026 })).advances.filter((row: { note: string }) => row.note.startsWith("Декларация 130 в архиве")).map((row: { quarter: number }) => row.quarter)];
  await recordFiling(s.call, "303", 2026, 1, "2026-04-10");
  assert.deepEqual(await both(1), [null, null, "filed", 0, []], "303 записан без архива");
  await s.travel("2026-07-10");
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  assert.deepEqual(await both(2), ["2026-06-30", "2026-06-30", "filed", 1, [2]], "130 в архиве");
  await s.travel("2027-01-20");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  assert.deepEqual((await both(2)).slice(0, 4), ["2026-12-31", "2026-12-31", "closed_year", 1], "год закрыт");
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  assert.deepEqual(await both(2), ["2026-06-30", "2026-06-30", "filed", 1, [2]], "год переоткрыт");
});
