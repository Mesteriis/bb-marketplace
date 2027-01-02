import { readRuleSnapshot } from "../../storage/project-rules.ts";
import { liveForTransfer, requestTextBytes } from "../../storage/export/live.ts";
import { readPassport } from "../../storage/project-passport.ts";
import { wholeCheckOf, type ProjectCommandEvidence, type RuleCheckEvidence } from "../../storage/pipeline-whole-check.ts";
import { commandCheckReport, parseCheckDigest } from "../../domain/check-digest.ts";
import { introductionBindingId } from "../../storage/pipeline-introduction.ts";
import { size } from "../../context/sanitizer.ts";
import { projectCheckLine, resultPath } from "./result-file.ts";
import { readStageNote } from "../../storage/pipeline-stage-note.ts";
import { readRun, readVersion } from "./store.ts";
import { inRun } from "../../ports/stage-brief.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { readAttemptRoleVersion, readRoleVersion } from "../../storage/role-versions.ts";
import { MAX_PROJECT_MAP_BYTES } from "../../domain/introduction-map.ts";
import { readProjectMap } from "../../storage/project-map.ts";
import { cleanerOf, type Cleaner } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { codeForExport, portableDocument, portableIdentifier, portableText } from "../../storage/export/clean.ts";
import { MAX_EXPORT_BYTES, MAX_REQUEST_BYTES, requestSnapshot, transferFail, type ExportChoice, type ExportChoices, type ExportSkip, type ExportTarget, type ProjectMapAttachment, type RequestSnapshot } from "../../domain/request-transfer.ts";
import { linkSnapshot } from "../../storage/export/references.ts";
import { readExportJournal } from "./export-journal.ts";
import { tooLarge } from "../../storage/export/format.ts";

const EXPORT_HEAD = `SELECT c.id,c.project_id AS projectId,c.title,c.goal,c.state,
    c.created_at AS createdAt,c.updated_at AS updatedAt,c.rev,
    COALESCE((SELECT seq FROM event ORDER BY seq DESC LIMIT 1),0) AS high,
    (SELECT rev FROM pipeline_run WHERE campaign_id=c.id) AS runRev,
    (SELECT attempt_id FROM live_run WHERE campaign_id=c.id AND report_json IS NOT NULL ORDER BY rowid DESC LIMIT 1) AS liveAttempt,
    (SELECT json_group_array(json_array(id,rev,cardRev)) FROM (
      SELECT t.id,t.rev,pc.rev AS cardRev FROM task t LEFT JOIN pipeline_card pc ON pc.task_id=t.id
      WHERE t.campaign_id=c.id ORDER BY t.id)) AS cardRevs
    FROM campaign c`;
const TASKS = "SELECT id FROM task WHERE campaign_id = ?";
type Row = Record<string, string | number | null>;
type Request = { id: string; projectId: string | null; title: string; goal: string | null; state: string; createdAt: number; updatedAt: number };
type Select = (sql: string) => object[];
export type ExportAccess = (rd: SqlReader, projectId: string | null) => boolean;

const PRIVATE_DOCS = `WITH wanted(id) AS (VALUES (?)) SELECT key,value AS bodyJson FROM meta WHERE
  substr(key,1,length('pipeline:requirements:[' || json_quote((SELECT id FROM wanted)) || ',')) = 'pipeline:requirements:[' || json_quote((SELECT id FROM wanted)) || ','
  OR substr(key,1,length('pipeline:requirement-snapshot:[' || json_quote((SELECT id FROM wanted)) || ',')) =
      'pipeline:requirement-snapshot:[' || json_quote((SELECT id FROM wanted)) || ','
  OR key IN (SELECT 'pipeline:requirement-verdict:' || id FROM task WHERE campaign_id = (SELECT id FROM wanted))
  ORDER BY key`;

const OWNER_TEXT = new Set(["title", "goal", "criterionText", "purpose", "basis", "branch"]);
const AGENT_TEXT = new Set(["cardTitle", "description", "verdictText", "text", "recommendation", "reason", "place", "problem", "need", "note"]);
const DOCUMENT_ROOT = { scopeJson: ["scope"], exclusionsJson: ["exclusions"], acceptanceJson: ["acceptance"], affectedJson: ["affected"] } as const;

function identifiers(stored: Row[string]): string[] {
  if (typeof stored !== "string") return [];
  const values: unknown = JSON.parse(stored);
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) throw new Error("Список ссылок повреждён");
  return values.map(portableIdentifier);
}
const HASH_FIELDS = new Set(["base", "fingerprint", "head", "commit", "sha256", "hash", "candidate"]);
const ID_FIELDS = new Set(["id", "taskId", "parentId", "role", "contractId", "requirementId", "evidenceId", "dependsOn", "criterionId", "runId", "configId", "profileId"]);
const CLOSED_FIELDS = new Set(["state", "phase", "kind", "stage", "verdict", "status", "result", "level", "outcome",
  "code", "source", "model", "provider", "reasoning", "wait"]);
const MODEL_FIELDS = new Set(["model", "provider", "reasoning"]);
const NUMBER_FIELDS = new Set(["createdAt", "updatedAt", "number", "round", "revision", "at", "run", "complete", "simulated",
  "size", "step", "startedAt", "endedAt", "version", "returns", "no"]);

function projectValue(key: string, value: Row[string]): unknown {
  if (key === "requirementIdsJson" || key === "blockTaskIdsJson") return identifiers(value);
  if (key.endsWith("Json")) return typeof value === "string"
    ? portableDocument(value, [...(DOCUMENT_ROOT[key as keyof typeof DOCUMENT_ROOT] ?? [])]) : null;
  if (key === "key") return typeof value === "string" ? "doc-" + sha256Hex(value) : null;
  if (NUMBER_FIELDS.has(key)) return value;
  if (typeof value !== "string") return value;
  if (OWNER_TEXT.has(key) || AGENT_TEXT.has(key)) return value;
  if (HASH_FIELDS.has(key)) return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? value : null;
  if (ID_FIELDS.has(key)) return portableIdentifier(value);
  if (MODEL_FIELDS.has(key)) return codeForExport(value);
  if (CLOSED_FIELDS.has(key)) return value;
  throw new Error("Поле экспорта не классифицировано");
}

function projectRow(row: Row): object {
  const { digestJson, baselineJson, ...fields } = row;
  const digest = typeof digestJson === "string" ? parseCheckDigest(digestJson) : undefined;
  const data = Object.fromEntries(Object.entries(fields).map(([key, value]) =>
    [({ cardTitle: "title", criterionText: "text" } as Record<string, string>)[key] ?? key.replace(/Json$/, ""), projectValue(key, value)]));
  const earlier = commandCheckReport(typeof baselineJson === "string" ? baselineJson : null);
  return { ...data, ...(digest === undefined ? {} : { digest }), ...(earlier === undefined ? {} : {
    baseline: { ...earlier, previousFailures: earlier.previousFailures.map(item => ({ ...item, criterionId: portableIdentifier(item.criterionId) })) },
  }) };
}

export function exportChoices(uow: UnitOfWork, access: ExportAccess): ExportChoices | undefined {
  const clean = cleanerOf(uow);
  if (!clean) return undefined;
  const titleOf = ({ id, title }: ExportChoice) => ({ id, title: portableText(clean, title) });
  return uow.read((rd) => ({
    projects: rd.all<ExportChoice>("SELECT id, name AS title FROM project WHERE EXISTS (SELECT 1 FROM campaign WHERE project_id = project.id) ORDER BY name,id")
      .filter(({ id }) => access(rd, id)).map(titleOf),
    requests: rd.all<ExportChoice & { projectId: string | null }>("SELECT id,title,project_id AS projectId FROM campaign ORDER BY title,id")
      .filter(({ projectId }) => access(rd, projectId)).map(titleOf),
  }));
}

function projectOf(rd: SqlReader, id: string | null, campaign: string) {
  if (id === null) return null;
  const project = rd.get<ExportChoice>("SELECT id,name AS title FROM project WHERE id = ?", [id]);
  if (!project) return null;
  const pinned = introductionBindingId(rd, campaign);
  const binding = pinned === null ? undefined : rd.get<Row>(`SELECT git_transport AS source,base_commit AS base,repo_identity_hash AS fingerprint
    FROM project_binding WHERE project_id = ? AND (? IS NULL OR id=?) ORDER BY (state='active') DESC,id LIMIT 1`,
  [id, pinned ?? null, pinned ?? null]);
  const passport = readPassport(rd, id);
  return { id, title: project.title, repository: binding === undefined ? null : projectRow(binding),
    ...(passport.check || passport.run || passport.checkOff ? { passport } : {}) };
}

function planning(rows: Select) {
  return {
    questions: rows("SELECT id,text,status,options_json AS optionsJson,recommendation,blocks_json AS blockTaskIdsJson FROM question WHERE campaign_id=? ORDER BY id"),
    changes: rows("SELECT id,kind,state,impact_json AS impactJson FROM change_request WHERE campaign_id=? ORDER BY id"),
    cards: rows(`SELECT t.id,t.title AS cardTitle,t.parent_id AS parentId,t.phase,c.no AS number,c.kind,c.stage_key AS stage,c.role,c.what AS description,
      c.plan_json AS planJson,c.verdict,c.verdict_text AS verdictText,c.head_commit AS head,c.round,
      c.returns,c.return_cause_json AS returnCauseJson,c.wait_reason AS wait,t.created_at AS createdAt,t.updated_at AS updatedAt
      FROM task t LEFT JOIN pipeline_card c ON c.task_id=t.id WHERE t.campaign_id=? ORDER BY t.id`),
    dependencies: rows(`SELECT d.task_id AS taskId,d.depends_on_task_id AS dependsOn,d.kind FROM task_dependency d
      WHERE d.task_id IN (${TASKS}) ORDER BY d.task_id,d.depends_on_task_id,d.kind`),
    contracts: rows(`SELECT id,rev_no AS revision,purpose,scope_json AS scopeJson,exclusions_json AS exclusionsJson,
      acceptance_json AS acceptanceJson,status FROM product_contract_revision WHERE campaign_id=? ORDER BY rev_no,id`),
    requirements: rows("SELECT id,code,text,status,contract_rev_id AS contractId,rev AS revision FROM requirement WHERE campaign_id=? ORDER BY id"),
    requirementLinks: rows(`SELECT l.id,l.requirement_id AS requirementId,l.task_id AS taskId,l.evidence_id AS evidenceId,l.kind
      FROM requirement_link l JOIN requirement r ON r.id=l.requirement_id WHERE r.campaign_id=? ORDER BY l.id`),
    requirementHistory: rows(PRIVATE_DOCS),
    plans: rows("SELECT id,rev_no AS revision,diff_json AS changesJson FROM plan_revision WHERE campaign_id=? ORDER BY rev_no,id"),
    decisions: rows(`SELECT id,kind,subject_json AS subjectJson,basis,affected_json AS affectedJson,decided_at AS at
      FROM decision WHERE campaign_id=? ORDER BY at,id`),
  };
}

function quality(rows: Select) {
  return {
    checks: rows(`SELECT run_id AS id,task_id AS taskId,run_no AS run,candidate,complete,simulated FROM check_run
      WHERE task_id IN (${TASKS}) ORDER BY task_id,run_no`),
    checkResults: rows(`SELECT r.run_id AS runId,r.criterion_id AS criterionId,r.evidence_id AS evidenceId,r.criterion_version AS revision,
      r.criterion_text AS criterionText,r.result,r.reason,r.size_bytes AS size,r.sha256,o.digest_json AS digestJson FROM check_result r
      LEFT JOIN check_command_output o ON o.run_id=r.run_id AND o.criterion_id=r.criterion_id
      WHERE r.run_id IN (SELECT run_id FROM check_run WHERE task_id IN (${TASKS})) ORDER BY r.run_id,r.criterion_id`),
    acceptance: rows(`SELECT id,task_id AS taskId,result,created_at AS at FROM acceptance
      WHERE task_id IN (${TASKS}) ORDER BY id`),
    stageChecks: rows(`SELECT task_id AS taskId,step,round,commit_sha AS "commit",outcome,report_json AS baselineJson FROM pipeline_check
      WHERE task_id IN (${TASKS}) ORDER BY task_id,round,started_at,step`),
    evidence: rows(`SELECT id,task_id AS taskId,level,result,source_commit AS "commit",requirement_ids_json AS requirementIdsJson,
      artifact_hash AS hash FROM evidence WHERE task_id IN (${TASKS}) ORDER BY id`),
    artifacts: rows(`SELECT id,task_id AS taskId,kind,revision,sha256,size FROM artifact
      WHERE task_id IN (${TASKS}) ORDER BY id`),
  };
}

function stageFiles(version: NonNullable<ReturnType<typeof readVersion>>, id: string, cards: RequestSnapshot["cards"]) {
  const paths = new Map(version.stages.map((stage) => [stage.key, stage.produces]));
  return cards.flatMap(({ phase, stage, head }) => {
    const path = stage === null ? undefined : paths.get(stage);
    return phase === "accepted" && path && head ? [{ path: inRun(path, id), commit: head, sha256: null }] : [];
  });
}

function archivedMeasurement({ head, exitCode, summary, command, changedPaths, unavailable }: ProjectCommandEvidence) {
  return { head, exitCode, summary, command, changedPaths: changedPaths?.slice(), unavailable };
}

function ruleHistory(rd: SqlReader, runId: string, checks: readonly RuleCheckEvidence[] | undefined): Pick<RequestSnapshot, "rules" | "ruleChecks"> {
  const rules = readRuleSnapshot(rd, runId).map(({ id, text, command }) => ({ id: portableIdentifier(id), text, command }));
  const ruleChecks = checks?.map(({ ids, command, outcome, reason, candidate, baseline, sourceRefs }) => ({
    ids: ids.map(portableIdentifier), command, outcome, reason, candidate: archivedMeasurement(candidate),
    baseline: baseline && archivedMeasurement(baseline), sourceRefs: sourceRefs?.map(({ taskId, round, commandNo }) =>
      ({ taskId: portableIdentifier(taskId), round, commandNo })),
  }));
  return { ...(rules.length ? { rules } : {}), ...(ruleChecks?.length ? { ruleChecks } : {}) };
}

function runOf(rd: SqlReader, clean: Cleaner, id: string, cards: RequestSnapshot["cards"]) {
  const run = readRun(rd, id);
  const version = run?.version == null ? undefined : readVersion(rd, run.pipeline_id, run.version);
  const report = run && wholeCheckOf(rd, id);
  const check = report?.projectCheck;
  const view = run === undefined ? null : {
    ...projectRow({ state: run.state, stage: run.stage_key, branch: run.branch, head: run.result_head,
      result: run.result, startedAt: run.started_at, endedAt: run.ended_at }),
    ...(run.finish_started ? { finishStarted: true } : {}),
    ...(check ? { projectCheck: portableText(clean, `Команда проекта: ${projectCheckLine(check)}`) } : {}),
  };
  const resultHash = run?.wait_params?.resultFileHash;
  const files: RequestSnapshot["files"] = version ? stageFiles(version, id, cards) : [];
  if (version && run?.result_head) files.push({
    path: resultPath(version, id), commit: run.result_head,
    sha256: typeof resultHash === "string" ? resultHash : null,
  });
  const distinct = new Map(files.map((file) => [file.commit + ":" + file.path, file]));
  const ownerNotes = version?.stages.flatMap(({ key }) => {
    const note = readStageNote(rd, id, key);
    return note === null ? [] : [{ stage: key, text: note }];
  }) ?? [];
  return {
    ...ruleHistory(rd, id, report?.ruleChecks), ownerNotes, run: view, files: [...distinct.values()].map(({ path, ...file }) => ({ ...file, path: portableText(clean, path) })),
    pipelines: version ? [{ id: version.pipeline_id, version: version.version, body: portableDocument(canonicalJson(version)) }] : [],
  };
}

function versions(rd: SqlReader, rows: Select) {
  const assignments = rows(`SELECT a.id,a.task_id AS taskId,a.model,a.provider_id AS provider,a.reasoning_level AS reasoning,
    a.effective_config_id AS configId,s.profile_revision_id AS profileId,c.snapshot_json AS configJson,
    c.requested_json AS requestedJson,c.observed_json AS observedJson FROM execution_attempt a
    LEFT JOIN assignment s ON s.id=a.assignment_id LEFT JOIN effective_agent_config c ON c.id=a.effective_config_id AND c.attempt_id=a.id WHERE a.task_id IN (${TASKS}) ORDER BY a.id`);
  const roles = new Map<string, { id: string; version: number; body: ReturnType<typeof portableDocument> }>();
  const executions = assignments.map((a) => {
    const pin = readAttemptRoleVersion(rd, String((a as { id: string }).id));
    const role = pin === undefined ? undefined : readRoleVersion(rd, pin.roleId, pin.version);
    if (role && role.hash === pin?.roleHash) roles.set(role.roleId + ":" + role.version, {
      id: role.roleId, version: role.version, body: portableDocument(canonicalJson(role)),
    });
    return { ...a, roleVersion: pin === undefined ? null : portableDocument(canonicalJson(pin)) };
  });
  const profiles = rows(`SELECT DISTINCT v.id,v.rev_no AS version,v.body_json AS bodyJson FROM agent_profile_revision v
    JOIN assignment s ON s.profile_revision_id=v.id WHERE s.task_id IN (${TASKS}) ORDER BY v.id`);
  return { roles: [...roles.values()], profiles, executions };
}

export function requestSnapshotAt(rd: SqlReader, clean: Cleaner, { projectId, ...request }: Request) {
  const rows: Select = (sql) => rd.all<Row>(sql, [request.id]).map((row) => projectRow(row));
  const plan = planning(rows);
  const reviewFindings = rows(`SELECT task_id AS taskId,no,round,step,place,problem,need,state,note FROM review_finding
    WHERE task_id IN (${TASKS}) ORDER BY task_id,no`);
  const cards = requestSnapshot.shape.cards.parse(plan.cards);
  const specialists = rd.all<{ taskId: string; value: string }>(`SELECT t.id AS taskId,m.value FROM task t
    JOIN meta m ON m.key='specialist:' || t.id WHERE t.campaign_id=? ORDER BY t.id`, [request.id]);
  return requestSnapshot.parse({
    request: projectRow(request), project: projectOf(rd, projectId, request.id),
    ...plan, ...(reviewFindings.length ? { reviewFindings } : {}), ...quality(rows), ...runOf(rd, clean, request.id, cards), ...versions(rd, rows),
    specialists: specialists.map(({ taskId, value }) => ({ taskId, body: portableDocument(value) })),
    ...liveForTransfer(rd, request.id), journal: [], missing: [],
  });
}

type HeadRow = Request & { rev: number; high: number; runRev: number | null; cardRevs: string; liveAttempt: string | null };

function selectHead(rd: SqlReader, target: ExportTarget, access: ExportAccess): HeadRow[] {
  if (target.scope === "project") return access(rd, target.id)
    ? rd.all<HeadRow>(`${EXPORT_HEAD} WHERE c.project_id=? ORDER BY c.id`, [target.id]) : [];
  return rd.all<HeadRow>(`${EXPORT_HEAD} WHERE c.id=?`, [target.id]).filter(({ projectId }) => access(rd, projectId));
}

function exportHead(uow: UnitOfWork, target: ExportTarget, access: ExportAccess) {
  return uow.read((rd) => {
    const rows = selectHead(rd, target, access);
    const high = rows[0]?.high ?? 0;
    const revisions = rows.map(({ id, rev, runRev, cardRevs, liveAttempt }) => [id, rev, runRev, cardRevs, liveAttempt]);
    const map = target.scope === "project" && rows.length > 0
      ? rd.get<{ bytes: number; stamp: string }>(`SELECT length(CAST(map_json AS BLOB)) AS bytes,
          json_array(source_run_id,commit_sha,created_at,stale_json,incomplete) AS stamp
         FROM project_map WHERE project_id=?`, [target.id]) ?? null : null;
    const attachment = map === null ? {} : readMapAttachment(rd, target.id, map.bytes);
    return {
      high, stamp: canonicalJson([high, revisions, map, attachment, rows[0]?.projectId ? readPassport(rd, rows[0].projectId) : null]),
      attachment,
      requests: rows.map(({ rev: _rev, high: _high, runRev: _run, cardRevs: _cards, liveAttempt: _live, ...request }) => request),
    };
  });
}

function readMapAttachment(rd: SqlReader, projectId: string, bytes: number): ProjectMapAttachment {
  if (bytes > MAX_PROJECT_MAP_BYTES) return { projectMapOmitted: "too_large" };
  try {
    const saved = readProjectMap(rd, projectId);
    if (saved === undefined) return {};
    return { projectMap: { commit: saved.commit, createdAt: saved.createdAt, map: saved.map,
      stale: [...saved.stale], incomplete: saved.incomplete } };
  } catch {
    return { projectMapOmitted: "unavailable" };
  }
}

export function exportAvailable(uow: UnitOfWork, target: ExportTarget, access: ExportAccess): boolean {
  return uow.read((rd) => {
    const row = target.scope === "project" ? rd.get<{ projectId: string }>(
      "SELECT id AS projectId FROM project WHERE id=? AND EXISTS (SELECT 1 FROM campaign WHERE project_id=project.id)", [target.id],
    ) : rd.get<{ projectId: string | null }>("SELECT project_id AS projectId FROM campaign WHERE id=?", [target.id]);
    return row !== undefined && access(rd, row.projectId);
  });
}

const skipReason = "Не удалось прочитать данные заявки.";
const absent = () => transferFail("not_found", "Заявка или проект не найдены.");

type Assemble<T> = (pack: { requests: RequestSnapshot[]; skipped: ExportSkip[] } & ProjectMapAttachment) => Promise<T>;

async function readOnce<T>(uow: UnitOfWork, target: ExportTarget, access: ExportAccess, clean: Cleaner, pause: () => Promise<void>, cancelled: () => boolean, assemble: Assemble<T>) {
  const head = exportHead(uow, target, access);
  if (head.requests.length === 0) return absent();
  const snapshots: RequestSnapshot[] = [];
  const skipped: ExportSkip[] = [];
  let total = 0;
  let slice = Date.now();
  await pause();
  for (const request of head.requests) {
    if (cancelled()) return transferFail("export_unavailable", "Экспорт отменён.");
    const one = readRequest(uow, request, clean);
    if (!one.ok) skipped.push(one.skip);
    else {
      total += one.bytes;
      if (total > MAX_EXPORT_BYTES) return tooLarge();
      snapshots.push(one.snapshot);
    }
    if (Date.now() - slice >= 20) { await pause(); slice = Date.now(); }
  }
  if (!await readExportJournal(uow, snapshots, head.high, pause, cancelled)) {
    return transferFail("export_unavailable", "Экспорт отменён.");
  }
  const result = await assemble({ requests: snapshots.map(linkSnapshot), skipped, ...head.attachment });
  if (cancelled()) return transferFail("export_unavailable", "Экспорт отменён.");
  if (exportHead(uow, target, access).stamp !== head.stamp) return undefined;
  return result;
}

function readRequest(uow: UnitOfWork, request: Request, clean: Cleaner) {
  try {
    const snapshot = uow.read((rd) => requestSnapshotAt(rd, clean, request));
    const bytes = size(canonicalJson(snapshot));
    if ((snapshot.liveShots === undefined ? bytes : requestTextBytes(snapshot)) <= MAX_REQUEST_BYTES) return { ok: true as const, snapshot, bytes };
    return { ok: false as const, skip: { id: portableIdentifier(request.id), title: portableText(clean, request.title), reason: "Размер заявки превышает 8 МиБ." } };
  } catch {
    let title: string;
    try { title = portableText(clean, request.title); } catch { title = portableIdentifier(request.id); }
    return { ok: false as const, skip: { id: portableIdentifier(request.id), title, reason: skipReason } };
  }
}

export async function readExport<T>(uow: UnitOfWork, target: ExportTarget, access: ExportAccess, pause: () => Promise<void>, cancelled: () => boolean, assemble: Assemble<T>) {
  const clean = cleanerOf(uow);
  if (!clean) return transferFail("export_unavailable", "Не удалось получить очиститель текста.");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await readOnce(uow, target, access, clean, pause, cancelled, assemble);
    if (result !== undefined) return result;
  }
  return transferFail("export_changed", "Данные менялись во время экспорта. Попробуйте ещё раз.");
}
