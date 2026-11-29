// S16
import type { WriteBackRequest } from "../../core/edit-session.ts";
import type { Database } from "better-sqlite3";
import { z } from "zod";
import { CommanderError } from "../../core/errors.ts";
import type { AgentJobStore, Checkpoint, JobStore } from "../../core/job-store.ts";
import { Fingerprint, Initiator, OperationJob, type OperationPlan } from "../../core/model.ts";
import { ResourcePath } from "../../core/path.ts";
import { Size } from "../../core/size.ts";

interface JobRow {
  row_id: string;
  id: string;
  plan_json: string;
  state: string;
  progress_json: string;
  current_item: number | null;
  pending_conflict_json: string | null;
  items_json: string;
  error_json: string | null;
  created_at: string;
  updated_at: string;
  initiator_kind: string;
  thread_id: string | null;
  awaits_owner: number;
}

const TERMINAL_STATES = "('completed', 'failed', 'cancelled', 'unknown')";
const PATCH_FIELDS = new Set<PropertyKey>([
  "state", "progress", "currentItem", "pendingConflict", "items", "error", "updatedAt", "awaitsOwner",
]);
const TERMINAL_LIMIT = 1000;

const Timestamp = z.string().datetime();
const JobId = z.string().uuid();
// Reserve the UUIDv8 prefix, including the group that holds the high rowid bits.
const DAMAGED_ALIAS = /^00000000-([0-9a-f]{4})-8000-8000-([0-9a-f]{12})$/i;
const CheckpointValue = z.strictObject({
  jobId: JobId,
  itemIndex: z.number().int().min(0),
  phase: z.enum(["prepared", "copying", "committed", "verified", "source_removed"]),
  bytesDone: Size,
  tempPath: ResourcePath.nullable(),
  tempFingerprint: Fingerprint.optional(),
  via: z.enum(["rename", "copy"]).optional(),
  targetPath: ResourcePath.nullable(),
  expectTarget: z.union([Fingerprint, z.literal("absent")]).nullable(),
  expectTargetProof: z.enum(["version", "sha", "none"]).optional(),
  verified: Fingerprint.pick({ size: true, sha256: true }).nullable(),
  committed: Fingerprint.optional(),
  writing: z.strictObject({ offset: Size, length: z.number().int().nonnegative() }).optional(),
  cleanup: z.strictObject({ tempPath: ResourcePath, tempFingerprint: Fingerprint }).optional(),
  commitIntent: z.union([
    z.strictObject({
      kind: z.literal("temp").optional(), size: Size, sha256: z.string().regex(/^[0-9a-f]{64}$/), tempFingerprint: Fingerprint,
    }),
    z.strictObject({
      kind: z.literal("direct"), target: ResourcePath, uploadId: z.string().min(1).max(1024).nullable(),
      size: Size.optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), evidence: z.string().max(1_048_576).optional(),
    }).refine((intent) => (intent.size === undefined) === (intent.sha256 === undefined),
      { message: "size and sha256 are saved together" }),
  ]).optional(),
  sourceHash: Fingerprint.shape.sha256,
});

interface CheckpointRow {
  job_id: string;
  item_index: number;
  phase: string;
  bytes_done: string;
  temp_path_json: string | null;
  temp_fingerprint_json: string | null;
  via: string | null;
  target_path_json: string | null;
  expect_target_json: string | null;
  expect_target_proof: string | null;
  verified_json: string | null;
  committed_json: string | null;
  writing_json: string | null;
  cleanup_json: string | null;
  commit_intent_json?: string | null;
  source_hash: string | null;
  at: string;
}

function decodeJson(value: string | null): unknown {
  return value === null ? null : JSON.parse(value);
}

function encodeJson(value: object | string | null): string | null {
  return value === null ? null : JSON.stringify(value);
}

function normalizeTimestamp(value: string): string {
  return new Date(value).toISOString();
}

function mutableColumns(job: OperationJob) {
  return {
    state: job.state,
    progress_json: JSON.stringify(job.progress),
    current_item: job.currentItem,
    pending_conflict_json: encodeJson(job.pendingConflict),
    items_json: JSON.stringify(job.items),
    error_json: encodeJson(job.error),
    updated_at: normalizeTimestamp(job.updatedAt),
    awaits_owner: job.awaitsOwner ? 1 : 0,
  };
}

function decodeJob(row: JobRow): OperationJob | null {
  try {
    const job = OperationJob.parse({
      id: row.id,
      plan: decodeJson(row.plan_json),
      state: row.state,
      progress: decodeJson(row.progress_json),
      currentItem: row.current_item,
      pendingConflict: decodeJson(row.pending_conflict_json),
      items: decodeJson(row.items_json),
      error: decodeJson(row.error_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      awaitsOwner: z.literal([0, 1]).parse(row.awaits_owner) === 1,
    });
    const { initiator } = job.plan;
    const threadId = initiator.kind === "agent" ? initiator.threadId : null;
    return initiator.kind === row.initiator_kind && threadId === row.thread_id ? job : null;
  } catch {
    return null;
  }
}

function rowUuid(rowId: string): string {
  // The last 12 hex digits hold the low 48 bits, and the second UUID group
  // holds the high 16 bits of the signed SQLite rowid without loss.
  const hex = BigInt.asUintN(64, BigInt(rowId)).toString(16).padStart(16, "0");
  return `00000000-${hex.slice(0, 4)}-8000-8000-${hex.slice(4)}`;
}

function rowIdFromUuid(uuid: string): string | null {
  const parts = DAMAGED_ALIAS.exec(uuid);
  return parts && parts[0] === uuid && uuid === uuid.toLowerCase()
    ? BigInt.asIntN(64, BigInt(`0x${parts[1]}${parts[2]}`)).toString()
    : null;
}

function assertWritableJobId(id: string): void {
  if (DAMAGED_ALIAS.test(id)) {
    throw new CommanderError("internal", "Damaged job aliases are read-only");
  }
}

function unreadableJob(row: JobRow, id: string): OperationJob {
  // Present a terminal record with no executable resources. Keep the damaged
  // row intact for diagnosis and never allow a state update to revive it.
  const createdAt = Timestamp.safeParse(row.created_at).data ?? "1970-01-01T00:00:00.000Z";
  const initiator = Initiator.safeParse(row.initiator_kind === "owner"
    ? { kind: row.initiator_kind }
    : { kind: row.initiator_kind, threadId: row.thread_id });
  // S2 permits a delete plan with no target directory or target expectation.
  // The diagnostic item also has no source, so it describes no file operation.
  const plan: OperationPlan = {
    id,
    kind: "delete",
    createdAt,
    initiator: initiator.data ?? { kind: "owner" },
    sourceEndpoint: null,
    targetEndpoint: null,
    targetDir: null,
    items: [{ source: null, target: null, kind: "other", fingerprint: null, expectTarget: null }],
    conflictPolicy: "ask",
    route: "same-endpoint",
    verify: "size",
    totalBytes: "0",
    digest: "0".repeat(64),
  };
  return OperationJob.parse({
    id,
    plan,
    state: "unknown",
    progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "0" },
    currentItem: null,
    pendingConflict: null,
    awaitsOwner: false,
    items: [{ outcome: "unknown", error: null }],
    error: { code: "internal", message: "Stored job is damaged", retryable: false },
    createdAt,
    updatedAt: Timestamp.safeParse(row.updated_at).data ?? createdAt,
  });
}

export function createSqliteJobStore(db: Database, edit?: {
  record(input: WriteBackRequest, jobId: string, createdAt: string): void;
}): AgentJobStore {
  const insert = db.prepare(`
    INSERT INTO jobs (
      id, plan_json, state, progress_json, current_item, pending_conflict_json,
      items_json, error_json, created_at, updated_at, initiator_kind, thread_id, awaits_owner
    ) VALUES (
      @id, @plan_json, @state, @progress_json, @current_item, @pending_conflict_json,
      @items_json, @error_json, @created_at, @updated_at, @initiator_kind, @thread_id, @awaits_owner
    ) ON CONFLICT(id) DO NOTHING
  `);
  const beyondRetentionLimit = db.prepare("SELECT 1 FROM jobs LIMIT 1 OFFSET ?").pluck();
  const deleteCheckpoints = db.prepare("DELETE FROM checkpoints WHERE job_id = (SELECT id FROM jobs WHERE rowid = ?)");
  const deleteJob = db.prepare("DELETE FROM jobs WHERE rowid = ?");

  // Read rowid as text to keep all 64 bits.
  const jobRows = "SELECT CAST(rowid AS TEXT) AS row_id, * FROM jobs";
  const byId = db.prepare<[string], JobRow>(`${jobRows} WHERE id = ?`);
  const byRowId = db.prepare<[string], JobRow>(`${jobRows} WHERE rowid = ?`);
  const byUpdate = db.prepare<[], JobRow>(`${jobRows} ORDER BY updated_at DESC, id ASC`);
  const agentRows = (scope: "all" | "thread") => db.prepare<{
    threadId?: string; states: string | null; scanLimit: number;
  }, JobRow>(`${jobRows}
    WHERE initiator_kind = 'agent' ${scope === "thread" ? "AND thread_id = @threadId" : ""}
      AND (@states IS NULL OR state IN (SELECT value FROM json_each(@states)))
    ORDER BY updated_at DESC, id ASC LIMIT @scanLimit
  `);
  const byThread = agentRows("thread");
  const allAgents = agentRows("all");
  const maxPageScan = 200;
  const scanRows = (scope: "owner" | "agent") => db.prepare<{ cursor: string | null; threadId?: string }, JobRow>(`${jobRows}
    WHERE (@cursor IS NULL OR rowid < CAST(@cursor AS INTEGER))
      ${scope === "agent" ? "AND initiator_kind = 'agent' AND thread_id = @threadId" : ""}
    ORDER BY rowid DESC LIMIT ${maxPageScan + 1}
  `);
  const ownerScan = scanRows("owner");
  const agentScan = scanRows("agent");
  const approvalRecorded = db.prepare<[string], number>(
    "SELECT 1 FROM commander_owner_approvals WHERE job_id = ?",
  ).pluck();
  const recordPausedApproval = db.prepare<[string]>(
    "INSERT OR IGNORE INTO commander_owner_approvals (job_id) VALUES (?)",
  );
  const countApprovals = db.prepare<[string], { thread: number; total: number }>(`
    SELECT count(CASE WHEN thread_id = ? THEN 1 END) AS thread, count(*) AS total
    FROM jobs WHERE state = 'pending' AND awaits_owner = 1 AND initiator_kind = 'agent'
  `);
  const countStoredTerminal = db.prepare<[], number>(
    `SELECT count(*) FROM jobs WHERE state IN ${TERMINAL_STATES}`,
  ).pluck();
  const storedNonterminal = db.prepare<[], JobRow>(`${jobRows} WHERE state NOT IN ${TERMINAL_STATES}`);
  const expiredRows = db.prepare<[string, number], { row_id: string }>(`
    SELECT CAST(row_id AS TEXT) AS row_id FROM (
      SELECT rowid AS row_id, id, updated_at FROM jobs WHERE state IN ${TERMINAL_STATES}
      UNION ALL
      SELECT rowid AS row_id, id, updated_at FROM jobs
      WHERE rowid IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
    )
    ORDER BY updated_at DESC, id ASC LIMIT -1 OFFSET ?
  `);
  const updateJob = db.prepare(`
    UPDATE jobs SET state = @state, progress_json = @progress_json,
      current_item = @current_item, pending_conflict_json = @pending_conflict_json,
      items_json = @items_json, error_json = @error_json, updated_at = @updated_at,
      awaits_owner = @awaits_owner
    WHERE id = @id AND state = @expected
  `);
  // Prepared on first use: a store opened over a database that has not reached migration 8 yet must still work for jobs.
  let writeCheckpointStatement: ReturnType<typeof db.prepare> | null = null;
  const writeCheckpointSql = `
    INSERT INTO checkpoints (
      job_id, item_index, phase, bytes_done, temp_path_json, temp_fingerprint_json, via,
      target_path_json, expect_target_json, expect_target_proof, verified_json, committed_json,
      writing_json, cleanup_json, commit_intent_json, source_hash, at
    )
    SELECT @jobId, @itemIndex, @phase, @bytesDone, @tempPath, @tempFingerprint, @via,
      @targetPath, @expectTarget, @expectTargetProof, @verified, @committed, @writing, @cleanup, @commitIntent, @sourceHash, @at
    WHERE EXISTS (SELECT 1 FROM jobs WHERE id = @jobId)
    ON CONFLICT(job_id, item_index) DO UPDATE SET
      phase = excluded.phase, bytes_done = excluded.bytes_done,
      temp_path_json = excluded.temp_path_json,
      temp_fingerprint_json = excluded.temp_fingerprint_json, via = excluded.via,
      target_path_json = excluded.target_path_json,
      expect_target_json = excluded.expect_target_json, expect_target_proof = excluded.expect_target_proof, verified_json = excluded.verified_json,
      committed_json = excluded.committed_json,
      writing_json = excluded.writing_json, cleanup_json = excluded.cleanup_json,
      commit_intent_json = excluded.commit_intent_json,
      source_hash = excluded.source_hash, at = excluded.at
  `;
  const writeCheckpoint = { run: (params: Record<string, unknown>) => (writeCheckpointStatement ??= db.prepare(writeCheckpointSql)).run(params) };
  const readCheckpoint = db.prepare<[string, number], CheckpointRow>(
    "SELECT * FROM checkpoints WHERE job_id = ? AND item_index = ?",
  );

  function findDamagedRowByAlias(id: string): JobRow | null {
    const rowId = rowIdFromUuid(id);
    const row = rowId === null ? undefined : byRowId.get(rowId);
    return row && !JobId.safeParse(row.id).success ? row : null;
  }

  function showRow(row: JobRow): OperationJob {
    const job = decodeJob(row);
    if (job) return job;
    const id = JobId.safeParse(row.id).data ?? rowUuid(row.row_id);
    return unreadableJob(row, id);
  }

  const create = db.transaction((input: OperationJob, editWriteBack?: WriteBackRequest) => {
    const job = OperationJob.parse(input);
    // Alias IDs are reserved even when their row does not exist.
    // Normal job IDs come from randomUUID(), which produces UUIDv4.
    if (DAMAGED_ALIAS.test(job.id)) throw new CommanderError("already_exists", "Job already exists");
    const { initiator } = job.plan;
    const { changes } = insert.run({
      ...mutableColumns(job),
      id: job.id,
      plan_json: JSON.stringify(job.plan),
      created_at: normalizeTimestamp(job.createdAt),
      initiator_kind: initiator.kind,
      thread_id: initiator.kind === "agent" ? initiator.threadId : null,
    });
    if (changes !== 1) throw new CommanderError("already_exists", "Job already exists");
    // S16: aborting the receipt write also rolls back the job insert.
    if (editWriteBack) {
      if (!edit) throw new CommanderError("internal", "Writeback persistence is unavailable");
      edit.record(editWriteBack, job.id, normalizeTimestamp(job.createdAt));
    }
    if (!beyondRetentionLimit.get(TERMINAL_LIMIT)) return;

    const storedTerminalCount = countStoredTerminal.get() ?? 0;
    const damagedRowIds: string[] = [];
    for (const row of storedNonterminal.iterate()) {
      if (!decodeJob(row)) damagedRowIds.push(row.row_id);
    }
    if (storedTerminalCount + damagedRowIds.length <= TERMINAL_LIMIT) return;

    const expired = expiredRows.all(JSON.stringify(damagedRowIds), TERMINAL_LIMIT);
    for (const { row_id } of expired) {
      deleteCheckpoints.run(row_id);
      deleteJob.run(row_id);
    }
  });

  const update = db.transaction((id: string, patch: Parameters<JobStore["update"]>[1], expected: OperationJob["state"]) => {
    if (Reflect.ownKeys(patch).some((key) => !PATCH_FIELDS.has(key))) {
      throw new CommanderError("internal", "Job update contains an unsupported field");
    }
    const row = byId.get(id);
    if (!row || row.state !== expected) return false;
    const job = decodeJob(row);
    if (!job) return false;

    const next = { ...job, ...patch };
    if (job.state === "pending" && next.state !== "pending" && patch.awaitsOwner === undefined) {
      next.awaitsOwner = false;
    }
    const updated = updateJob.run({ ...mutableColumns(OperationJob.parse(next)), id, expected }).changes === 1;
    // S13: the running trigger covers ordinary approval. Record a direct pause in the same transaction.
    if (updated && job.state === "pending" && job.awaitsOwner && next.state === "awaiting_decision") {
      recordPausedApproval.run(id);
    }
    return updated;
  });

  return {
    hasOwnerApproval: (id) => approvalRecorded.get(id) === 1,
    approvalQueueSize: (threadId) => countApprovals.get(threadId)!,
    async create(job, editWriteBack) {
      create.immediate(job, editWriteBack);
    },
    async get(id) {
      const row = byId.get(id);
      const damaged = findDamagedRowByAlias(id);
      // An old physical ID can predate alias reservation. The two rows
      // share an identifier until retention removes one of them.
      if (damaged) return row ? null : unreadableJob(damaged, id);
      return row ? showRow(row) : null;
    },
    async list({ states, limit, threadId }) {
      if (limit <= 0 || states?.length === 0) return [];
      const jobs: OperationJob[] = [];
      // An unreadable row is `unknown` regardless of its stored state.
      // When unknown is requested, any stored state can contribute a row.
      const rows = threadId === undefined ? byUpdate.iterate()
        : (threadId === "*" ? allAgents : byThread).iterate({
          threadId,
          states: !states || states.includes("unknown") ? null : JSON.stringify(states),
          scanLimit: states ? -1 : limit,
        });
      for (const row of rows) {
        const job = showRow(row);
        if (!states || states.includes(job.state)) jobs.push(job);
        if (jobs.length >= limit) break;
      }
      return jobs;
    },
    async listUnknownPage({ states, limit, threadId, cursor }) {
      const jobs: OperationJob[] = [];
      const statement = threadId === undefined ? ownerScan : agentScan;
      let lastRow: string | undefined;
      let scanned = 0;
      for (const row of statement.iterate({ threadId, cursor: cursor ?? null })) {
        if (scanned === maxPageScan || jobs.length >= limit) return { jobs, nextCursor: lastRow };
        const job = showRow(row);
        if (states.includes(job.state)) jobs.push(job);
        lastRow = row.row_id;
        scanned++;
      }
      return { jobs };
    },
    async update(id, patch, expected) {
      assertWritableJobId(id);
      // Acquire the write lock before reading the row used to validate the patch.
      return update.immediate(id, patch, expected);
    },
    async checkpoint(input: Checkpoint) {
      assertWritableJobId(input.jobId);
      const checkpoint = CheckpointValue.parse(input);
      const { changes } = writeCheckpoint.run({
        ...checkpoint,
        tempPath: encodeJson(checkpoint.tempPath),
        tempFingerprint: encodeJson(checkpoint.tempFingerprint ?? null),
        via: checkpoint.via ?? null,
        targetPath: encodeJson(checkpoint.targetPath),
        expectTarget: encodeJson(checkpoint.expectTarget),
        expectTargetProof: checkpoint.expectTargetProof ?? null,
        verified: encodeJson(checkpoint.verified),
        committed: encodeJson(checkpoint.committed ?? null),
        writing: encodeJson(checkpoint.writing ?? null),
        commitIntent: encodeJson(checkpoint.commitIntent ?? null),
        cleanup: encodeJson(checkpoint.cleanup ?? null),
        sourceHash: checkpoint.sourceHash ?? null,
        at: new Date().toISOString(),
      });
      if (changes !== 1) throw new CommanderError("not_found", "Job not found");
    },
    async lastCheckpoint(jobId, itemIndex) {
      const row = readCheckpoint.get(jobId, itemIndex);
      if (!row) return null;
      try {
        Timestamp.parse(row.at);
        return CheckpointValue.parse({
          jobId: row.job_id,
          itemIndex: row.item_index,
          phase: row.phase,
          bytesDone: row.bytes_done,
          tempPath: decodeJson(row.temp_path_json),
          ...(row.temp_fingerprint_json === null ? {} : { tempFingerprint: decodeJson(row.temp_fingerprint_json) }),
          ...(row.via === null ? {} : { via: row.via }),
          targetPath: decodeJson(row.target_path_json),
          expectTarget: decodeJson(row.expect_target_json),
          ...(row.expect_target_proof === null ? {} : { expectTargetProof: row.expect_target_proof as "version" | "sha" | "none" }),
          verified: decodeJson(row.verified_json),
          ...(row.committed_json === null ? {} : { committed: decodeJson(row.committed_json) }),
          ...(row.writing_json === null ? {} : { writing: decodeJson(row.writing_json) }),
          ...(row.cleanup_json === null ? {} : { cleanup: decodeJson(row.cleanup_json) }),
          ...(row.commit_intent_json == null ? {} : { commitIntent: decodeJson(row.commit_intent_json) }),
          ...(row.source_hash === null ? {} : { sourceHash: row.source_hash }),
        });
      } catch {
        throw new CommanderError("internal", "Stored checkpoint is damaged");
      }
    },
  };
}
