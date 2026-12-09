// Backups and the contract review: a copy made by 914ec73d (before the review; captured with that version's own code from
// a synthetic registry) restores without the review's tables; a new copy carries runs, assessments (versions), verdicts,
// the owner's decisions, the masked text and the settings; a broken assessment row refuses the copy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { contractReviewTables } from "../../src/adapters/bb/contract-review/schema.ts";
import { docxOf, honestAssessment, servicesText } from "./fixtures.ts";
import { projectId, reviewProfile } from "./fixture.ts";

const at914ec73d = readFileSync(new URL("./fixtures/snapshot-914ec73d.json", import.meta.url));
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

test("копия 914ec73d восстанавливается без таблиц оценки; новая копия несёт оценку целиком; испорченная оценка отклоняется", { timeout: 60_000 }, async t => {
  const source = await reviewProfile(t);
  const old = decode(at914ec73d);
  const counts = preview(source.db, old);
  assert.deepEqual([counts.ledger_registry_records, ...contractReviewTables.map(table => counts[table])], [5, 0, 0, 0, 0, 0, 0, 0, 0]);
  await restore(source.db, old);
  const restored = await source.call("contractReview.view", { contractId: "old" });
  assert.deepEqual([restored.file?.name, restored.current, restored.assessment], ["old.txt", null, null]);

  const { settings } = await source.call("contractReview.settings");
  await source.call("contractReview.saveSettings", { ...settings, reviewModel: "claude-fable-5-2", maskNumbers: true });
  await source.call("contractReview.saveProfile", { contractId: "old", profile: { ownerRole: "provider", counterpartyKind: "individual" } });
  await source.call("registry.add", { kind: "contractVersion", id: "old-v2", contractId: "old", version: 2, startsOn: "2026-12-01", source: "Вторая версия" });
  await source.attach("old-v2", docxOf(servicesText), "services.docx", docx);
  await source.thread(1);
  await source.tool("ledger_contract_assessment", honestAssessment(source.requestOf(0)), source.spawned[0].id);
  await source.thread(2);
  await source.tool("ledger_contract_assessment_review", { requestId: source.requestOf(1), verdicts: [{ itemId: "risk-1", verdict: "confirm", note: "Так и есть." }] },
    source.spawned[1].id);
  const { assessment } = await source.call("contractReview.view", { contractId: "old" });
  await source.call("contractReview.decide", { contractId: "old", assessmentId: assessment.id, itemId: "item-1", state: "exclude", ownerText: null });
  const snapshot = decode(capture(source.db, "2026-12-06T12:00:00.000Z", 10_000_000));

  const target = await reviewProfile(t, { now: null });
  assert.deepEqual(contractReviewTables.map(table => preview(target.db, snapshot)[table]), [1, 1, 1, 1, 1, 1, 1, 8]);
  await restore(target.db, snapshot);
  const shown = await target.call("contractReview.view", { contractId: "old" });
  assert.deepEqual([shown.current.status, shown.assessment.version, shown.assessment.verdicts.length, shown.assessment.protocol[0].state, shown.profile.counterpartyKind],
    ["done", 1, 1, "exclude", "individual"]);
  assert.equal(shown.assessment.body.parties.items[1].label, "Juan Ejemplo Ficticio (contractor@example.com)");
  assert.equal((await target.call("contractReview.settings")).settings.reviewModel, "claude-fable-5-2");

  target.db.exec(`UPDATE ledger_contract_review_assessments SET body=json_set(body, '$.version', 7)`);
  assert.throws(() => capture(target.db, "2026-12-06T12:00:00.000Z", 10_000_000), /целостность/u);
});

test("копии старого (без раздела lifecycle) и нового формата восстанавливаются; старая оценка показывается без раздела", { timeout: 60_000 }, async t => {
  const source = await reviewProfile(t, { now: null });
  await source.contract("c1");
  await source.attach("c1-v1", docxOf(servicesText), "services.docx", docx);
  await source.thread(1);
  await source.tool("ledger_contract_assessment", honestAssessment(source.requestOf(0)), source.spawned[0].id);
  await source.thread(2);
  await source.tool("ledger_contract_assessment_review", { requestId: source.requestOf(1), verdicts: [] }, source.spawned[1].id);
  const fresh = decode(capture(source.db, "2026-12-07T12:00:00.000Z", 10_000_000));
  // The same profile as an assessment stored before the section existed.
  source.db.exec(`UPDATE ledger_contract_review_assessments SET body=json_remove(body, '$.body.lifecycle')`);
  const old = decode(capture(source.db, "2026-12-07T12:00:00.000Z", 10_000_000));

  const target = await reviewProfile(t, { now: null });
  await restore(target.db, fresh);
  assert.equal((await target.call("contractReview.view", { contractId: "c1" })).assessment.body.lifecycle.termination.status, "described");
  const again = await reviewProfile(t, { now: null });
  await restore(again.db, old);
  const shown = (await again.call("contractReview.view", { contractId: "c1" })).assessment;
  assert.deepEqual([shown.version, shown.body.lifecycle], [1, undefined]);
});
