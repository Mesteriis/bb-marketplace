// Every Ledger agent thread opens in BB's personal project with a personal workspace — no worktree, no checkout of a
// repository (an agent reads untrusted text: a contract, the web). Literals for all five roles: the contract review's
// assessor and reviewer, the radar's researcher and verifier, the radar's main chat. The fake BB (tests/support/
// bb-projects.ts) refuses a personal workspace outside the personal project with 400, as BB 0.50.1 does — so a wrong
// project fails here as it would on the real server. Runs started before (their requests in bb-main) still go on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BbRequestError, checkSpawn, personalProjectId, standardProjectId } from "../support/bb-projects.ts";
import { reviewProfile } from "../contract-review/fixture.ts";
import { docxOf, honestAssessment, servicesText } from "../contract-review/fixtures.ts";
import { lowValueLaw, radarProfile } from "../radar/fixture.ts";

const personal = { type: "host", workspace: { type: "personal" } };
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

test("подделка BB, как сервер 0.50.1: personal workspace в не-личном проекте — 400; в личном — принят", () => {
  assert.throws(() => checkSpawn({ projectId: standardProjectId, environment: personal }),
    (error: unknown) => error instanceof BbRequestError && error.status === 400 && error.message === "Personal workspaces are only supported for the personal project");
  assert.doesNotThrow(() => checkSpawn({ projectId: personalProjectId, environment: personal }));
});

test("оценка договора: оценщик и проверяющий — в личном проекте BB, personal workspace", { timeout: 60_000 }, async t => {
  const profile = await reviewProfile(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  const assessor = profile.spawned[0].args;
  assert.deepEqual([assessor.pluginMetadata.contractReview.role, assessor.projectId, assessor.environment], ["assessor", "personal-synthetic", personal]);
  await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id, "personal-synthetic");
  await profile.thread(2);
  const reviewer = profile.spawned[1].args;
  assert.deepEqual([reviewer.pluginMetadata.contractReview.role, reviewer.projectId, reviewer.environment], ["reviewer", "personal-synthetic", personal]);
  // The tool is checked against the project the thread really opened in: a call «from» bb-main is refused.
  const refused = await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id, "bb-main-synthetic");
  assert.match(JSON.stringify(refused), /недоступен/u);
  await profile.tool("ledger_contract_assessment_review", { requestId: profile.requestOf(1), verdicts: [] }, profile.spawned[1].id, "personal-synthetic");
  assert.equal((await profile.call("contractReview.view", { contractId: "c1" })).current.status, "done");
});

test("радар: исследователь, проверяющий и основной чат — в личном проекте BB, personal workspace", { timeout: 60_000 }, async t => {
  const radar = await radarProfile(t);
  await radar.call("radar.runNow");
  const [main] = radar.mains;
  assert.deepEqual([main.args.pluginMetadata.radar.role, main.args.projectId, main.args.environment], ["main", "personal-synthetic", personal]);
  const researcher = radar.spawned[0];
  assert.deepEqual([researcher.args.pluginMetadata.radar.role, researcher.args.projectId, researcher.args.environment],
    ["researcher", "personal-synthetic", personal]);
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [lowValueLaw()] }, researcher.id, "personal-synthetic");
  const verifier = radar.spawned[1];
  assert.deepEqual([verifier.args.pluginMetadata.radar.role, verifier.args.projectId, verifier.args.environment], ["verifier", "personal-synthetic", personal]);
});

test("прогон, начатый в bb-main до перехода, продолжается: его инструмент сверяется с bb-main, проверяющий открывается в личном проекте", { timeout: 60_000 }, async t => {
  const profile = await reviewProfile(t);
  await profile.contract("c1");
  await profile.attach("c1-v1", docxOf(servicesText), "a.docx", docx);
  await profile.thread(1);
  // The run as an earlier version stored it: the assessor's request in bb-main.
  profile.db.exec(`UPDATE ledger_contract_review_runs SET body=json_set(body, '$.assessor.projectId', '${standardProjectId}')`);
  const fromPersonal = await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id, personalProjectId);
  assert.match(JSON.stringify(fromPersonal), /недоступен/u);
  const accepted = await profile.tool("ledger_contract_assessment", honestAssessment(profile.requestOf(0)), profile.spawned[0].id, standardProjectId);
  assert.match(String(accepted), /^Принято/u);
  await profile.thread(2);
  assert.deepEqual([profile.spawned[1].args.projectId, profile.spawned[1].args.environment], [personalProjectId, personal]);
});

test("настройки оценки, сохранённые с выбранным проектом, читаются без него; проверка копии их принимает", { timeout: 60_000 }, async t => {
  const profile = await reviewProfile(t);
  profile.db.exec(`INSERT INTO ledger_contract_review_settings (id, body, at) VALUES (1, '{"projectId":"bb-main-synthetic","providerId":"claude-code","model":"claude-fable-5-2","reviewModel":"claude-opus-5-5","requestTtlMinutes":90,"showThreads":true,"maskNumbers":true}', '2026-12-06T10:00:00Z')`);
  assert.deepEqual((await profile.call("contractReview.settings")).settings, { providerId: "claude-code", model: "claude-fable-5-2",
    reviewModel: "claude-opus-5-5", requestTtlMinutes: 90, showThreads: true, maskNumbers: true });
  const { verifyContractReviewRows } = await import("../../src/adapters/bb/contract-review/schema.ts");
  assert.doesNotThrow(() => verifyContractReviewRows(profile.db as never));
});

test("настройки радара, сохранённые с выбранным проектом, читаются без него; проверка копии их принимает", { timeout: 60_000 }, async t => {
  const radar = await radarProfile(t);
  radar.db.exec(`UPDATE ledger_radar_settings SET body=json_set(body, '$.projectId', 'bb-main-synthetic', '$.hour', 9) WHERE id=1`);
  radar.db.exec(`INSERT OR IGNORE INTO ledger_radar_settings (id, body, at) VALUES (1, '{"projectId":"bb-main-synthetic","hour":9}', '2026-12-06T10:00:00Z')`);
  const { settings } = await radar.call("radar.runs");
  assert.deepEqual(["projectId" in settings, settings.hour], [false, 9]);
  const { verifyRadarRows } = await import("../../src/adapters/bb/radar/schema.ts");
  assert.doesNotThrow(() => verifyRadarRows(radar.db as never));
});

test("основной чат радара, открытый раньше в bb-main, заменяется новым в личном проекте; прежний не архивируется", { timeout: 60_000 }, async t => {
  const radar = await radarProfile(t);
  // The main chat an earlier version opened in bb-main.
  await radar.configure();
  radar.db.exec(`UPDATE ledger_radar_settings SET body=json_set(body, '$.mainThreadId', 'old-main')`);
  radar.harness.inspection.sdk.stub("threads.get", ((args: any) => ({ id: args.threadId, status: "idle", archivedAt: null, deletedAt: null,
    projectId: args.threadId === "old-main" ? standardProjectId : personalProjectId })) as never);
  await radar.call("radar.runNow");
  assert.deepEqual(radar.mains.map(row => [row.args.projectId, row.args.environment]), [[personalProjectId, personal]]);
  assert.equal(radar.spawned[0].args.parentThreadId, "main-1");
  assert.deepEqual(radar.archiveCalls, []);
  const journal = radar.db.prepare("SELECT action FROM ledger_radar_journal WHERE action LIKE 'radar.mainThread.%'").all().map((row: any) => row.action);
  assert.ok(journal.includes("radar.mainThread.moved"), JSON.stringify(journal));
  // A main chat already in the personal project stays.
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [] }, radar.spawned[0].id, personalProjectId);
  await radar.call("radar.runNow").catch(() => undefined);
  assert.equal(radar.mains.length, 1);
});
