// Миграция 0001: вся схема v1 (data-schema.md §1–§8, §7a; ADR-0002 §3) — единая начальная группа `additive`.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ: хост отвергает изменённый текст, а migrations.lock хранит отпечаток.
// Изменение схемы — новая миграция в диапазоне владельца и запрос архитектору (README §2.4), не правка этого файла.
// CREATE TABLE здесь намеренно БЕЗ `IF NOT EXISTS`: охрана данных при полном сбросе держится на правиле пустой базы раннера
// (migrate.ts, P3A-04d), а не на неидемпотентности этой миграции; повтор поверх чужих таблиц должен падать, а не молча пропускаться.
// Один SQL-оператор на элемент массива. Словари §0 записаны литералами (не берутся из domain): текст оператора заморожен.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

// Колонки, общие для всех таблиц (data-schema.md, «Соглашения»); `rev` — у изменяемых сущностей.
const AUDIT = "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL";
const REV = "rev INTEGER NOT NULL DEFAULT 1";
const bool = (name: string) => `${name} INTEGER NOT NULL DEFAULT 0 CHECK (${name} IN (0, 1))`;

const PHASE = "'inbox','analysis','ready','work','review','accepted','archived','cancelled'";
const AVAILABILITY = "'runnable','blocked','waiting_decision','needs_context','paused','unknown'";
const EXECUTION =
  "'none','queued','dispatching','running','awaiting_input','stop_requested','stopped','finished','failed_agent','failed_infra','lost','unknown','superseded'";
const BLOCK_REASON =
  "'dependency_open','decision_pending','context_missing','no_executor','node_unreachable','node_incompatible','node_draining','model_unavailable','skill_missing','mcp_tool_missing','auth_expired','budget_exceeded','paused_by_owner','paused_unverified','unknown_attempt_state','acceptance_pending','controller_unavailable','policy_denied','config_violation','enforcement_unavailable','node_quarantined','approval_required','write_scope_conflict','safe_mode'";
const EVIDENCE_LEVEL = "'claimed','found_in_code','verified_by_run','unverified'";
const EVIDENCE_RESULT = "'pass','fail','not_run','blocked','inconclusive'";
const CONFIDENCE = "'observed','reported','reconciled','inferred','coalesced'";
// Ссылка-заместитель (data-schema.md, «Соглашения», R03-05): объект удалён/перепривязан в BB, строка остаётся.
const REF = "ref_state TEXT NOT NULL DEFAULT 'ok' CHECK (ref_state IN ('ok','unavailable','replaced')), ref_note TEXT";
const oneOf = (column: string, values: string) => `${column} TEXT NOT NULL CHECK (${column} IN (${values}))`;

export const INITIAL_MIGRATION: MigrationDef = {
  logical: "0001",
  version: 1,
  group: "additive",
  statements: [
    // ── §1. Ядро кластера и узлы (federation) ───────────────────────────────────────────────────
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, ${AUDIT})`,
    `CREATE TABLE cluster (cluster_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 0, controller_node_id TEXT, ${oneOf("state", "'active','transferring','frozen'")}, ${REV}, ${AUDIT})`,
    `CREATE TABLE epoch_history (epoch INTEGER PRIMARY KEY, controller_node_id TEXT NOT NULL, started_at INTEGER NOT NULL, reason TEXT, revoked_prev TEXT, ${AUDIT})`,
    `CREATE TABLE cluster_node (node_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, ${oneOf("role", "'controller','participant'")}, key_fingerprint TEXT NOT NULL, identity_pubkey TEXT, instance_uuid TEXT, endpoint TEXT, protocol_min INTEGER, protocol_max INTEGER, imperium_version TEXT, bb_version TEXT, sdk_version TEXT, ${oneOf("admission", "'pending','admitted','draining','revoked','quarantined'")}, scopes_json TEXT, last_seen_ts INTEGER, link_state TEXT NOT NULL DEFAULT 'unknown' CHECK (link_state IN ('up','degraded','down','unknown')), credential_ref TEXT, ${REV}, ${AUDIT})`,
    `CREATE UNIQUE INDEX cluster_node_live_key ON cluster_node (cluster_id, key_fingerprint) WHERE admission IN ('admitted','draining')`,
    `CREATE TABLE node_capability_snapshot (id TEXT PRIMARY KEY, node_id TEXT NOT NULL, version INTEGER NOT NULL, taken_at INTEGER NOT NULL, fresh_until INTEGER, payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL, ${AUDIT}, UNIQUE (node_id, version))`,
    `CREATE TABLE lease (node_id TEXT PRIMARY KEY, lease_id TEXT NOT NULL, epoch INTEGER NOT NULL, granted_at INTEGER, ttl_ms INTEGER NOT NULL, renewed_seq INTEGER NOT NULL DEFAULT 0, ${AUDIT})`,
    `CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE project_binding (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, node_id TEXT NOT NULL, bb_project_id TEXT NOT NULL, source_ref TEXT, base_commit TEXT, git_transport TEXT CHECK (git_transport IS NULL OR git_transport IN ('shared_remote','bundle','patch')), repo_identity_hash TEXT, state TEXT NOT NULL, ${REF}, ${REV}, ${AUDIT}, UNIQUE (node_id, bb_project_id))`,

    // ── §2. Требования, кампании, задачи (planning, domain) ──────────────────────────────────────
    `CREATE TABLE campaign (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, goal TEXT, lead_profile_id TEXT, ${oneOf("state", "'draft','active','paused','completed','cancelled'")}, contract_rev_id TEXT, limits_json TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE coordinator_session (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, generation INTEGER NOT NULL, thread_node_id TEXT, thread_id TEXT, ${oneOf("state", "'active','retired','failed'")}, retired_reason TEXT, ${REF}, ${REV}, ${AUDIT}, UNIQUE (campaign_id, generation))`,
    `CREATE UNIQUE INDEX coordinator_session_one_active ON coordinator_session (campaign_id) WHERE state = 'active'`,
    `CREATE TABLE product_contract_revision (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, rev_no INTEGER NOT NULL, purpose TEXT, scope_json TEXT, exclusions_json TEXT, acceptance_json TEXT, ${oneOf("status", "'draft','accepted','superseded'")}, accepted_by_decision_id TEXT, ${AUDIT}, UNIQUE (campaign_id, rev_no))`,
    `CREATE TABLE requirement (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, code TEXT NOT NULL, text TEXT NOT NULL, ${oneOf("status", "'active','withdrawn'")}, contract_rev_id TEXT, ${REV}, ${AUDIT})`,
    `CREATE UNIQUE INDEX requirement_active_code ON requirement (campaign_id, code) WHERE status = 'active'`,
    `CREATE TABLE requirement_link (id TEXT PRIMARY KEY, requirement_id TEXT NOT NULL, task_id TEXT, evidence_id TEXT, kind TEXT NOT NULL, ${AUDIT})`,
    `CREATE TABLE change_request (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, source_command_id TEXT, ${oneOf("kind", "'discussion','proposal','directive'")}, ${oneOf("state", "'received','analyzing','awaiting_decision','applied','rejected','clarifying'")}, impact_json TEXT, decision_id TEXT, applied_contract_rev_id TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE task (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, project_id TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL, ${oneOf("phase", PHASE)}, ${oneOf("availability", AVAILABILITY)}, block_reason TEXT CHECK (block_reason IS NULL OR block_reason IN (${BLOCK_REASON})), current_assignment_id TEXT, current_attempt_id TEXT, priority INTEGER NOT NULL DEFAULT 0, plan_rev INTEGER NOT NULL DEFAULT 0, ${REV}, ${AUDIT}, CHECK ((availability = 'runnable') = (block_reason IS NULL)))`,
    `CREATE TABLE task_dependency (task_id TEXT NOT NULL, depends_on_task_id TEXT NOT NULL, kind TEXT NOT NULL, ${AUDIT}, PRIMARY KEY (task_id, depends_on_task_id, kind))`,
    `CREATE TABLE plan_revision (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, rev_no INTEGER NOT NULL, change_request_id TEXT, diff_json TEXT, ${AUDIT}, UNIQUE (campaign_id, rev_no))`,
    `CREATE TABLE decision (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, kind TEXT NOT NULL, subject_json TEXT, basis TEXT, authorized_by TEXT NOT NULL, affected_json TEXT, decided_at INTEGER NOT NULL, ${AUDIT})`,
    `CREATE TABLE question (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, addressee TEXT NOT NULL, text TEXT NOT NULL, options_json TEXT, recommendation TEXT, blocks_json TEXT, status TEXT NOT NULL, expires_policy TEXT, ${REV}, ${AUDIT})`,

    // ── §3. Назначения и исполнение (orchestration, federation) ──────────────────────────────────
    `CREATE TABLE assignment (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, profile_revision_id TEXT NOT NULL, assignee_node_id TEXT NOT NULL, assignee_host_id TEXT, context_bundle_id TEXT, authority_json TEXT NOT NULL, offline_policy_json TEXT, budget_json TEXT, ${oneOf("state", "'offered','accepted','active','completed','withdrawn','superseded'")}, ${bool("retry_on_absence")}, ${bool("side_effecting")}, epoch INTEGER NOT NULL DEFAULT 0, ${REV}, ${AUDIT})`,
    `CREATE UNIQUE INDEX assignment_one_live_owner ON assignment (task_id) WHERE state IN ('offered','accepted','active')`,
    `CREATE TABLE handoff (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, from_assignment_id TEXT NOT NULL, to_assignment_id TEXT, reason TEXT NOT NULL, task_rev INTEGER NOT NULL, result_ref TEXT, context_bundle_id TEXT, expected_outputs_json TEXT NOT NULL, acceptance_conditions_json TEXT NOT NULL, ${oneOf("state", "'awaiting_acceptance','accepted','unavailable','failed'")}, ${REV}, ${AUDIT})`,
    `CREATE TABLE execution_attempt (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, assignment_id TEXT NOT NULL, attempt_no INTEGER NOT NULL, node_id TEXT NOT NULL, host_id TEXT, thread_node_id TEXT, thread_id TEXT, provider_id TEXT, model TEXT, reasoning_level TEXT, environment_json TEXT, base_commit TEXT, head_commit TEXT, fence_epoch INTEGER NOT NULL, fence_attempt INTEGER NOT NULL, effective_config_id TEXT, ${oneOf("execution_state", EXECUTION)}, ${bool("late")}, ${REF}, ${REV}, ${AUDIT}, UNIQUE (task_id, attempt_no))`,
    `CREATE TABLE remote_dispatch (dispatch_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, assignment_id TEXT NOT NULL, attempt_id TEXT NOT NULL, epoch INTEGER NOT NULL, fence_epoch INTEGER NOT NULL, fence_attempt INTEGER NOT NULL, correlation_id TEXT NOT NULL, payload_hash TEXT NOT NULL, ${oneOf("side", "'controller','executor'")}, ${oneOf("state", "'intent','delivered','registered','spawning','bound','unknown','absent_confirmed','rejected','duplicate_fenced','terminal'")}, thread_node_id TEXT, thread_id TEXT, last_error_code TEXT, settled_at INTEGER, ${REF}, ${REV}, ${AUDIT}, UNIQUE (attempt_id, side))`,

    // ── §4. Профили и конфигурация (organization, capabilities, mcp) ─────────────────────────────
    `CREATE TABLE agent_profile (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, department TEXT NOT NULL, description TEXT, kind TEXT NOT NULL CHECK (kind IN ('specialist','coordinator','commissar','reviewer','assassin_specialist')), ${bool("archived")}, current_published_rev TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE agent_profile_revision (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, rev_no INTEGER NOT NULL, state TEXT NOT NULL, content_hash TEXT NOT NULL, supersedes_rev TEXT, body_json TEXT NOT NULL, ${AUDIT}, UNIQUE (profile_id, rev_no))`,
    `CREATE TABLE team (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE team_membership (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, team_id TEXT NOT NULL, role_in_team TEXT, project_limits_json TEXT, since INTEGER, until INTEGER, ${AUDIT})`,
    `CREATE TABLE skill_binding (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, source_json TEXT NOT NULL, tree_hash TEXT NOT NULL, version TEXT, revision TEXT, mode TEXT NOT NULL CHECK (mode IN ('mandatory','on_request')), delivery TEXT NOT NULL CHECK (delivery IN ('native_plugin_root','snapshot_inline')), body_json TEXT, snapshot_ref TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE mcp_connection (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, transport TEXT NOT NULL CHECK (transport IN ('stdio','streamable_http','legacy_http_sse')), descriptor_json TEXT NOT NULL, credential_ref TEXT, auth_json TEXT, protocol_version_pinned TEXT, owner_scope TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE mcp_binding (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, node_id TEXT NOT NULL, host_id TEXT, config_version INTEGER NOT NULL DEFAULT 1, availability TEXT NOT NULL CHECK (availability IN ('ok','degraded','down','auth_required','unreviewed')), process_ownership_json TEXT, discovered_json TEXT, health_json TEXT, credential_ref_resolved_on TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE tool_grant (id TEXT PRIMARY KEY, profile_revision_id TEXT NOT NULL, binding_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('tool','resource','resource_template','prompt')), name TEXT NOT NULL, schema_hash TEXT, mode TEXT NOT NULL CHECK (mode IN ('auto','ask','deny')), constraints_json TEXT, justification TEXT, expires_at INTEGER, ${REV}, ${AUDIT})`,
    `CREATE TABLE effective_agent_config (id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, config_hash TEXT NOT NULL, snapshot_json TEXT NOT NULL, requested_json TEXT, observed_json TEXT, diff_json TEXT, ${AUDIT})`,
    `CREATE TABLE permission_grant (id TEXT PRIMARY KEY, subject TEXT NOT NULL, permission TEXT NOT NULL, scope_json TEXT, granted_by TEXT NOT NULL, expires_at INTEGER, revoked_at INTEGER, ${REV}, ${AUDIT})`,
    `CREATE TABLE special_assignment (id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject_json TEXT, state TEXT NOT NULL, package_json TEXT, ${REV}, ${AUDIT})`,

    // ── §5. Контекст, артефакты, знания (context) ────────────────────────────────────────────────
    `CREATE TABLE context_bundle (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, assignment_id TEXT, contract_rev_id TEXT, manifest_hash TEXT, size_bytes INTEGER, ${oneOf("state", "'current','stale'")}, ${REV}, ${AUDIT})`,
    `CREATE TABLE context_bundle_item (id TEXT PRIMARY KEY, bundle_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('brief','requirement','contract','decision','artifact','file','doc')), source_uri TEXT, version TEXT, "commit" TEXT, hash TEXT, scope TEXT, author TEXT, access TEXT, included TEXT NOT NULL CHECK (included IN ('inline','by_ref')), ${AUDIT})`,
    `CREATE TABLE artifact (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, owner_node_id TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, sha256 TEXT NOT NULL, size INTEGER NOT NULL, author TEXT, scope TEXT, ${bool("pinned_by_release")}, ${REV}, ${AUDIT})`,
    `CREATE TABLE artifact_availability (artifact_id TEXT NOT NULL, node_id TEXT NOT NULL, ${oneOf("state", "'absent','downloading','present','corrupt'")}, verified_at INTEGER, ${AUDIT}, PRIMARY KEY (artifact_id, node_id))`,
    `CREATE TABLE knowledge_item (id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, statement TEXT NOT NULL, ${oneOf("status", "'proposed','verified','stale','revoked'")}, current_rev INTEGER NOT NULL DEFAULT 1, valid_until INTEGER, sdk_scope TEXT, revoked_at INTEGER, ${REV}, ${AUDIT})`,
    `CREATE TABLE knowledge_revision (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, rev_no INTEGER NOT NULL, statement TEXT NOT NULL, source TEXT, source_version TEXT, observed_at INTEGER, status TEXT NOT NULL, author TEXT, change_reason TEXT, ${AUDIT}, UNIQUE (item_id, rev_no))`,
    `CREATE TABLE knowledge_link (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, task_id TEXT, requirement_id TEXT, context_bundle_id TEXT, kind TEXT NOT NULL, ${AUDIT})`,
    `CREATE TABLE context_measure (id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, bundle_id TEXT, items_inline INTEGER, items_by_ref INTEGER, bytes_inline INTEGER, instruction_chars INTEGER, tool_schema_bytes INTEGER, dedupe_hits INTEGER, usage_json TEXT, rotation_of TEXT, at INTEGER NOT NULL, ${AUDIT})`,

    // ── §6. Качество и выпуск (quality) ──────────────────────────────────────────────────────────
    `CREATE TABLE criterion (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, text TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, mandatory INTEGER NOT NULL DEFAULT 1 CHECK (mandatory IN (0, 1)), changed_by TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE evidence (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, ${oneOf("level", EVIDENCE_LEVEL)}, ${oneOf("applicability", "'current','needs_review','reaffirmed','superseded'")}, applicability_reason TEXT, superseded_by TEXT, covers_paths_json TEXT, env_fingerprint TEXT, requirement_ids_json TEXT, contract_rev_id TEXT, source_commit TEXT, test_version TEXT, artifact_hash TEXT, node_id TEXT, thread_node_id TEXT, thread_id TEXT, profile_rev_ids TEXT, effective_config_hash TEXT, environment_json TEXT, command TEXT, started_at INTEGER, finished_at INTEGER, ${oneOf("result", EVIDENCE_RESULT)}, log_ref TEXT, executor TEXT, limits TEXT, ${REF}, ${REV}, ${AUDIT})`,
    `CREATE TABLE acceptance (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, by_identity TEXT NOT NULL, result TEXT NOT NULL, ${AUDIT})`,
    `CREATE TABLE release_candidate (id TEXT PRIMARY KEY, version TEXT NOT NULL, "commit" TEXT NOT NULL, artifacts_json TEXT, matrix_json TEXT, state TEXT NOT NULL, ${REV}, ${AUDIT})`,
    `CREATE TABLE release_candidate_evidence (release_candidate_id TEXT NOT NULL, evidence_id TEXT NOT NULL, ${AUDIT}, PRIMARY KEY (release_candidate_id, evidence_id))`,

    // ── §7. Журнал, outbox, inbox (storage) ──────────────────────────────────────────────────────
    `CREATE TABLE event (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, origin_node_id TEXT NOT NULL, origin_seq INTEGER NOT NULL, source_ts INTEGER NOT NULL, received_ts INTEGER NOT NULL, ${oneOf("confidence", CONFIDENCE)}, prev_hash TEXT, hash TEXT, actor_json TEXT, action TEXT NOT NULL, reason TEXT, permission_json TEXT, command_id TEXT, correlation_id TEXT, causation_id TEXT, entity_refs_json TEXT, result TEXT NOT NULL, payload_json TEXT, ${AUDIT}, UNIQUE (origin_node_id, origin_seq))`,
    `CREATE TRIGGER event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'event is append-only'); END`,
    `CREATE TRIGGER event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT, 'event is append-only'); END`,
    // INSERT OR REPLACE не вызывает триггер DELETE (рекурсивные триггеры выключены): конфликтную вставку отвергаем до замены.
    `CREATE TRIGGER event_no_replace BEFORE INSERT ON event WHEN EXISTS (SELECT 1 FROM event WHERE seq = NEW.seq OR id = NEW.id OR (origin_node_id = NEW.origin_node_id AND origin_seq = NEW.origin_seq)) BEGIN SELECT RAISE(ABORT, 'event is append-only'); END`,
    `CREATE TABLE command_log (command_id TEXT PRIMARY KEY, actor_json TEXT, name TEXT NOT NULL, expected_rev INTEGER, outcome_json TEXT, ${AUDIT})`,
    `CREATE TABLE outbox (id TEXT PRIMARY KEY, kind TEXT NOT NULL, target_node_id TEXT, ${oneOf("effect_class", "'read','idempotent','mutating'")}, payload_json TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, correlation_id TEXT, causation_id TEXT, fence_epoch INTEGER, fence_attempt INTEGER, ${oneOf("state", "'pending','inflight','done','unknown','failed','cancelled'")}, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, last_error TEXT, completed_at INTEGER, ${AUDIT})`,
    `CREATE TABLE inbox (id TEXT PRIMARY KEY, source TEXT NOT NULL, source_key TEXT NOT NULL, payload_json TEXT NOT NULL, received_ts INTEGER NOT NULL, processed_at INTEGER, result TEXT, ${AUDIT}, UNIQUE (source, source_key))`,

    // ── §7а. Подтверждение владельца, health, комиссар (ADR-0011, ADR-0012) ──────────────────────
    `CREATE TABLE owner_credential (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('passphrase_scrypt','webauthn')), public_key TEXT, kdf_params TEXT, revoked_at INTEGER, ${AUDIT})`,
    `CREATE TABLE approval (command_id TEXT PRIMARY KEY, env_mode TEXT NOT NULL, payload_hash TEXT NOT NULL, nonce TEXT NOT NULL UNIQUE, not_after INTEGER NOT NULL, proof_kind TEXT NOT NULL, outcome TEXT, ${AUDIT})`,
    `CREATE TABLE host_environment (node_id TEXT NOT NULL, host_id TEXT NOT NULL, provider TEXT, env_mode TEXT NOT NULL CHECK (env_mode IN ('P','G')), isolation TEXT NOT NULL CHECK (isolation IN ('gateway_only','enforced')), topology_checked INTEGER NOT NULL DEFAULT 0 CHECK (topology_checked IN (0, 1)), method TEXT, evidence_level TEXT, at INTEGER NOT NULL, ${AUDIT}, PRIMARY KEY (node_id, host_id))`,
    `CREATE TABLE approval_lockout (id TEXT PRIMARY KEY, until INTEGER, failures INTEGER NOT NULL DEFAULT 0, ${AUDIT})`,
    `CREATE TABLE health_check (name TEXT PRIMARY KEY, state TEXT NOT NULL, since INTEGER, detail_json TEXT, observed_at INTEGER, ${AUDIT})`,
    `CREATE TABLE health_event (id TEXT PRIMARY KEY, name TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, detail_json TEXT, at INTEGER NOT NULL, ${AUDIT})`,
    `CREATE TABLE commissar_intervention (id TEXT PRIMARY KEY, rule TEXT NOT NULL, reason TEXT, observed_json TEXT, action TEXT NOT NULL, result TEXT, task_id TEXT, attempt_id TEXT, at INTEGER NOT NULL, ${AUDIT})`,
    `CREATE TABLE retry_policy (scope TEXT PRIMARY KEY, max_attempts INTEGER NOT NULL, backoff_json TEXT, same_failure_limit INTEGER, ${AUDIT})`,

    // ── §8. Upstream (upstreams) ─────────────────────────────────────────────────────────────────
    `CREATE TABLE upstream_component (id TEXT PRIMARY KEY, source_url TEXT NOT NULL, subdir TEXT, baseline_commit TEXT, license_spdx TEXT, license_file_hash TEXT, imported_paths_json TEXT, variant TEXT NOT NULL CHECK (variant IN ('builtin','fork','mechanism','clean_room')), local_patches_ref TEXT, ${REV}, ${AUDIT})`,
    `CREATE TABLE upstream_candidate (id TEXT PRIMARY KEY, component_id TEXT NOT NULL, commit_id TEXT NOT NULL, summary TEXT, discovered_at INTEGER, ${AUDIT}, UNIQUE (component_id, commit_id))`,
    `CREATE TABLE upstream_decision (id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('not_applicable','deferred','ported')), analysis_json TEXT, decided_by TEXT, accepted_in_release TEXT, ${AUDIT})`,

    // ── §8а. Индексы (имена и определения — литерал data-schema.md §8а) ──────────────────────────
    `CREATE INDEX outbox_due ON outbox (state, next_at)`,
    `CREATE INDEX outbox_target ON outbox (target_node_id, state, next_at)`,
    `CREATE INDEX inbox_pending ON inbox (received_ts) WHERE processed_at IS NULL`,
    `CREATE INDEX event_correlation ON event (correlation_id)`,
    `CREATE INDEX task_board ON task (campaign_id, phase, availability)`,
    `CREATE INDEX task_parent ON task (parent_id)`,
    `CREATE INDEX task_dependency_reverse ON task_dependency (depends_on_task_id)`,
    `CREATE INDEX assignment_task ON assignment (task_id, state)`,
    `CREATE INDEX attempt_open ON execution_attempt (execution_state) WHERE execution_state NOT IN ('stopped','finished','failed_agent','failed_infra','superseded')`,
    `CREATE INDEX attempt_thread ON execution_attempt (thread_node_id, thread_id) WHERE thread_id IS NOT NULL`,
    `CREATE INDEX dispatch_open ON remote_dispatch (state) WHERE state NOT IN ('terminal','rejected','duplicate_fenced')`,
    `CREATE INDEX dispatch_thread ON remote_dispatch (thread_node_id, thread_id) WHERE thread_id IS NOT NULL`,
    `CREATE INDEX requirement_link_task ON requirement_link (task_id)`,
    `CREATE INDEX requirement_link_req ON requirement_link (requirement_id)`,
    `CREATE INDEX evidence_task ON evidence (task_id)`,

    // Версия схемы — последний оператор группы: пишется в той же транзакции хоста, что и операторы (ADR-0002 §3).
    schemaVersionStatement(1),
  ],
};
