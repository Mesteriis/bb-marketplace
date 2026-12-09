// Backups and the quick actions: a new copy carries the runs, the package versions, the reviewer's verdicts and the
// journal; a copy made by 0df55908 (the books, before the actions; captured with that version's own code from a synthetic
// profile with an assessment) restores without them; a broken package row refuses the copy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { contractActionTables } from "../../src/adapters/bb/contract-actions/schema.ts";
import { until, reviewProfile } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, servicesText } from "../contract-review/fixtures.ts";
import { honestPackage } from "./fixtures.ts";

const at0df55908 = readFileSync(new URL("./fixtures/snapshot-0df55908.json", import.meta.url));
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const terminate = { kind: "terminate", date: "2027-03-31", ground: "without_cause", comment: "" } as const;

test("копия с комплектами восстанавливается целиком; копия до комплектов — без их таблиц; испорченный комплект отклоняется", { timeout: 120_000 }, async t => {
  const source = await reviewProfile(t, { now: null });
  await source.contract("c1");
  await source.attach("c1-v1", docxOf(servicesText), "services.docx", docx);
  await source.thread(1);
  await source.tool("ledger_contract_assessment", honestAssessment(source.requestOf(0)), source.spawned[0].id);
  await source.thread(2);
  await source.tool("ledger_contract_assessment_review", { requestId: source.requestOf(1), verdicts: [] }, source.spawned[1].id);
  const before = decode(capture(source.db, "2026-12-07T12:00:00.000Z", 10_000_000));
  const assessmentId = (await source.call("contractReview.view", { contractId: "c1" })).assessment.id;
  await source.call("contractActions.start", { contractId: "c1", assessmentId, form: terminate });
  await until(() => source.spawned.length >= 3, "тред составителя");
  await until(() => source.db.prepare("SELECT 1 FROM ledger_contract_action_runs WHERE instr(body, '\"threadId\":\"thread-3\"') > 0").get() !== undefined, "привязка");
  await source.tool("ledger_contract_package", honestPackage(source.spawned[2].args.pluginMetadata.contractAction.requestId), "thread-3");
  await until(() => source.db.prepare("SELECT 1 FROM ledger_contract_action_runs WHERE instr(body, '\"threadId\":\"thread-4\"') > 0").get() !== undefined, "проверяющий");
  await source.tool("ledger_contract_package_review", { requestId: source.spawned[3].args.pluginMetadata.contractAction.requestId,
    verdicts: [{ itemId: "document", verdict: "confirm", note: "Верно." }] }, "thread-4");
  const fresh = decode(capture(source.db, "2026-12-07T12:00:00.000Z", 10_000_000));
  assert.deepEqual(contractActionTables.map(table => preview(source.db, fresh)[table]), [1, 1, 1, 5]);

  const target = await reviewProfile(t, { now: null });
  await restore(target.db, fresh);
  const item = (await target.call("contractActions.view", { contractId: "c1" })).items[0];
  assert.deepEqual([item.run.state, item.package.version, item.package.body.document.title, item.package.verdicts.map((row: any) => row.verdict)],
    ["reviewed", 1, "Notice of Termination", ["confirm"]]);

  // A copy made by 0df55908, before the actions: restores, the actions are empty, its assessment is there.
  const older = decode(at0df55908);
  assert.deepEqual(contractActionTables.map(table => preview(target.db, older)[table] ?? 0), [0, 0, 0, 0]);
  const empty = await reviewProfile(t, { now: null });
  await restore(empty.db, older);
  assert.deepEqual((await empty.call("contractActions.view", { contractId: "c1" })).items, []);
  // 0df55908 had no section «lifecycle» yet: the assessment is there without it, an action can not stand on it.
  const old = (await empty.call("contractReview.view", { contractId: "c1" })).assessment;
  assert.deepEqual([old.version, old.body.lifecycle], [1, undefined]);
  await assert.rejects(empty.call("contractActions.preview", { contractId: "c1", assessmentId: old.id, form: terminate }),
    /В этой оценке нет раздела «Расторжение, продление, изменение условий»: оцените договор заново\./u);
  // The copy of this code before any action restores too.
  const plain = await reviewProfile(t, { now: null });
  await restore(plain.db, before);
  assert.deepEqual((await plain.call("contractActions.view", { contractId: "c1" })).items, []);

  target.db.exec(`UPDATE ledger_contract_action_packages SET body=json_set(body, '$.version', 7)`);
  assert.throws(() => capture(target.db, "2026-12-07T12:00:00.000Z", 10_000_000), /целостность/u);
});
