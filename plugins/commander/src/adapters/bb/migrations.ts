import { EDIT_MIGRATION } from "./edit-store.ts";

// Append only. BB identifies each migration by its position and SQL hash.
export const MIGRATIONS: string[] = [
  `
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY NOT NULL,
      plan_json TEXT NOT NULL,
      state TEXT NOT NULL,
      progress_json TEXT NOT NULL,
      current_item INTEGER,
      pending_conflict_json TEXT,
      items_json TEXT NOT NULL,
      error_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      initiator_kind TEXT NOT NULL,
      thread_id TEXT,
      awaits_owner INTEGER NOT NULL DEFAULT 0
        CHECK (awaits_owner IN (0, 1) AND (awaits_owner = 0 OR state = 'pending'))
    );

    CREATE INDEX IF NOT EXISTS jobs_state_updated_at ON jobs (state, updated_at);

    CREATE TABLE IF NOT EXISTS checkpoints (
      job_id TEXT NOT NULL,
      item_index INTEGER NOT NULL,
      phase TEXT NOT NULL,
      bytes_done TEXT NOT NULL,
      temp_path_json TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (job_id, item_index)
    );
  `,
  `
    ALTER TABLE checkpoints ADD COLUMN target_path_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN expect_target_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN verified_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN committed_json TEXT;
  `,
  `
    ALTER TABLE checkpoints ADD COLUMN temp_fingerprint_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN via TEXT CHECK (via IN ('rename', 'copy'));
  `,
  `
    ALTER TABLE checkpoints ADD COLUMN writing_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN cleanup_json TEXT;
    ALTER TABLE checkpoints ADD COLUMN source_hash TEXT;
  `,
  `
  CREATE INDEX IF NOT EXISTS jobs_agent_updated_at ON jobs (thread_id, updated_at DESC, id ASC)
    WHERE initiator_kind = 'agent';
  CREATE TABLE IF NOT EXISTS commander_owner_approvals (job_id TEXT PRIMARY KEY);
  CREATE TRIGGER IF NOT EXISTS commander_record_owner_approval AFTER UPDATE OF state ON jobs
    WHEN old.awaits_owner = 1 AND new.state = 'running'
    BEGIN INSERT OR IGNORE INTO commander_owner_approvals VALUES (new.id); END;
  CREATE TRIGGER IF NOT EXISTS commander_forget_owner_approval AFTER DELETE ON jobs
    BEGIN DELETE FROM commander_owner_approvals WHERE job_id = old.id; END;
`,
  `
    CREATE INDEX IF NOT EXISTS jobs_pending_owner_by_thread ON jobs (thread_id)
      WHERE state = 'pending' AND awaits_owner = 1 AND initiator_kind = 'agent';
    CREATE INDEX IF NOT EXISTS jobs_agent_thread_scan ON jobs (thread_id) WHERE initiator_kind = 'agent';
  `,
  `
    CREATE TABLE IF NOT EXISTS scan_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'cancelled', 'interrupted')),
      job_json TEXT NOT NULL
    );
  `,
  `
    ALTER TABLE checkpoints ADD COLUMN commit_intent_json TEXT;
  `,
  `
    CREATE TABLE IF NOT EXISTS archives (
      id TEXT PRIMARY KEY NOT NULL,
      source_json TEXT NOT NULL,
      fingerprint_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_referenced_at TEXT NOT NULL
    );
  `,
  // S16
  EDIT_MIGRATION,
  // S24: connection profiles of the network providers; no secret is stored here, only Vault refs.
  // credential_deletions holds Vault removals that must still happen (they survive a restart).
  `
    CREATE TABLE IF NOT EXISTS connection_profiles (
      id TEXT PRIMARY KEY NOT NULL,
      protocol TEXT NOT NULL CHECK (protocol IN ('s3', 'webdav', 'smb', 'ftp')),
      json TEXT NOT NULL,
      target_generation INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0,
      secret_at TEXT,
      probe_marks_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plan_stamps (
      plan_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      generation INTEGER NOT NULL,
      PRIMARY KEY (plan_id, endpoint)
    );
    CREATE TABLE IF NOT EXISTS credential_deletions (
      ref TEXT PRIMARY KEY NOT NULL,
      created_at TEXT NOT NULL
    );
  `,
  `
    ALTER TABLE checkpoints ADD COLUMN expect_target_proof TEXT CHECK (expect_target_proof IN ('version', 'sha', 'none'));
  `,
  // S36: packages and per-file integrity records. Existing jobs and profiles keep their migrations.
  `
    CREATE TABLE extensions (
      id TEXT NOT NULL,
      version TEXT NOT NULL,
      dir TEXT NOT NULL,
      source TEXT NOT NULL,
      sha256_manifest TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('enabled', 'disabled', 'modified', 'incompatible')),
      installed_at TEXT NOT NULL,
      active INTEGER NOT NULL CHECK (active IN (0, 1)),
      previous_version TEXT,
      manifest_json TEXT NOT NULL,
      PRIMARY KEY (id, version)
    );
    CREATE UNIQUE INDEX extensions_active ON extensions (id) WHERE active = 1;
    CREATE TABLE extension_files (
      id TEXT NOT NULL,
      version TEXT NOT NULL,
      path TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('file', 'symlink')),
      sha256 TEXT NOT NULL,
      executable INTEGER NOT NULL CHECK (executable IN (0, 1)),
      PRIMARY KEY (id, version, path),
      FOREIGN KEY (id, version) REFERENCES extensions (id, version) ON DELETE CASCADE
    );
  `,
  // S36 review: older installations get a full integrity pass before refreshing file metadata.
  `ALTER TABLE extension_files ADD COLUMN stamp TEXT;`,
  `
    CREATE TABLE extension_staging (
      dir TEXT PRIMARY KEY NOT NULL,
      pid INTEGER NOT NULL CHECK (pid > 0),
      started_at TEXT NOT NULL
    );
  `,
  // S36b: transient preview leases and persisted integrity reports.
  `
    ALTER TABLE extension_staging ADD COLUMN expires_at INTEGER;
    ALTER TABLE extension_staging ADD COLUMN token_hash TEXT;
    ALTER TABLE extension_staging ADD COLUMN package_hash TEXT;
    ALTER TABLE extension_staging ADD COLUMN source_json TEXT;
    CREATE UNIQUE INDEX extension_staging_token ON extension_staging (token_hash) WHERE token_hash IS NOT NULL;
    ALTER TABLE extensions ADD COLUMN modified_json TEXT;
  `,
  `
    CREATE TABLE connection_profiles_v2 (
      id TEXT PRIMARY KEY NOT NULL,
      protocol TEXT NOT NULL,
      json TEXT NOT NULL,
      target_generation INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0,
      secret_at TEXT,
      probe_marks_json TEXT,
      created_at TEXT NOT NULL
    );
    INSERT INTO connection_profiles_v2
      SELECT id, protocol, json, target_generation, revision, secret_at, probe_marks_json, created_at
      FROM connection_profiles;
    DROP TABLE connection_profiles;
    ALTER TABLE connection_profiles_v2 RENAME TO connection_profiles;
  `,
];
