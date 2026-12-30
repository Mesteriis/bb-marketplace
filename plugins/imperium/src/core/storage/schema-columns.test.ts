// P3A-04, D1/QA M43 и др.: колонки каждой таблицы 0001 — литерал, перенесённый вручную из data-schema.md §1–§8, §7a
// (формат: имя ТИП [pk] [!=NOT NULL] [=умолчание]; у PRIMARY KEY SQLite не отмечает NOT NULL).
// Колонки created_at/updated_at/created_by (INTEGER !, INTEGER !, TEXT !) есть у каждой таблицы и проверяются отдельно.
// Для таблиц §4, §6, §8 документ перечисляет колонки без типов; типы выведены из соглашений (время INTEGER, остальное TEXT).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";

const AUDIT_TAIL = ", created_at INTEGER !, updated_at INTEGER !, created_by TEXT !";

const EXPECTED_COLUMNS: Record<string, string> = {
  acceptance: "id TEXT pk, task_id TEXT !, by_identity TEXT !, result TEXT !",
  agent_profile: "id TEXT pk, name TEXT !, slug TEXT !, department TEXT !, description TEXT, kind TEXT !, archived INTEGER ! =0, current_published_rev TEXT, rev INTEGER ! =1",
  agent_profile_revision: "id TEXT pk, profile_id TEXT !, rev_no INTEGER !, state TEXT !, content_hash TEXT !, supersedes_rev TEXT, body_json TEXT !",
  approval: "command_id TEXT pk, env_mode TEXT !, payload_hash TEXT !, nonce TEXT !, not_after INTEGER !, proof_kind TEXT !, outcome TEXT",
  approval_lockout: "id TEXT pk, until INTEGER, failures INTEGER ! =0",
  artifact: "id TEXT pk, project_id TEXT !, task_id TEXT, owner_node_id TEXT !, kind TEXT !, revision INTEGER ! =1, sha256 TEXT !, size INTEGER !, author TEXT, scope TEXT, pinned_by_release INTEGER ! =0, rev INTEGER ! =1",
  artifact_availability: "artifact_id TEXT pk !, node_id TEXT pk !, state TEXT !, verified_at INTEGER",
  assignment: "id TEXT pk, task_id TEXT !, profile_revision_id TEXT !, assignee_node_id TEXT !, assignee_host_id TEXT, context_bundle_id TEXT, authority_json TEXT !, offline_policy_json TEXT, budget_json TEXT, state TEXT !, retry_on_absence INTEGER ! =0, side_effecting INTEGER ! =0, epoch INTEGER ! =0, rev INTEGER ! =1",
  campaign: "id TEXT pk, project_id TEXT, title TEXT !, goal TEXT, lead_profile_id TEXT, state TEXT !, contract_rev_id TEXT, limits_json TEXT, rev INTEGER ! =1",
  change_request: "id TEXT pk, campaign_id TEXT !, source_command_id TEXT, kind TEXT !, state TEXT !, impact_json TEXT, decision_id TEXT, applied_contract_rev_id TEXT, rev INTEGER ! =1",
  cluster: "cluster_id TEXT pk, epoch INTEGER ! =0, controller_node_id TEXT, state TEXT !, rev INTEGER ! =1",
  cluster_node: "node_id TEXT pk, cluster_id TEXT !, role TEXT !, key_fingerprint TEXT !, identity_pubkey TEXT, instance_uuid TEXT, endpoint TEXT, protocol_min INTEGER, protocol_max INTEGER, imperium_version TEXT, bb_version TEXT, sdk_version TEXT, admission TEXT !, scopes_json TEXT, last_seen_ts INTEGER, link_state TEXT ! ='unknown', credential_ref TEXT, rev INTEGER ! =1",
  command_log: "command_id TEXT pk, actor_json TEXT, name TEXT !, expected_rev INTEGER, outcome_json TEXT",
  commissar_intervention: "id TEXT pk, rule TEXT !, reason TEXT, observed_json TEXT, action TEXT !, result TEXT, task_id TEXT, attempt_id TEXT, at INTEGER !",
  context_bundle: "id TEXT pk, task_id TEXT !, assignment_id TEXT, contract_rev_id TEXT, manifest_hash TEXT, size_bytes INTEGER, state TEXT !, rev INTEGER ! =1",
  context_bundle_item: "id TEXT pk, bundle_id TEXT !, kind TEXT !, source_uri TEXT, version TEXT, commit TEXT, hash TEXT, scope TEXT, author TEXT, access TEXT, included TEXT !",
  context_measure: "id TEXT pk, attempt_id TEXT !, bundle_id TEXT, items_inline INTEGER, items_by_ref INTEGER, bytes_inline INTEGER, instruction_chars INTEGER, tool_schema_bytes INTEGER, dedupe_hits INTEGER, usage_json TEXT, rotation_of TEXT, at INTEGER !",
  coordinator_session: "id TEXT pk, campaign_id TEXT !, generation INTEGER !, thread_node_id TEXT, thread_id TEXT, state TEXT !, retired_reason TEXT, ref_state TEXT ! ='ok', ref_note TEXT, rev INTEGER ! =1",
  criterion: "id TEXT pk, task_id TEXT !, text TEXT !, version INTEGER ! =1, mandatory INTEGER ! =1, changed_by TEXT, rev INTEGER ! =1",
  decision: "id TEXT pk, campaign_id TEXT !, kind TEXT !, subject_json TEXT, basis TEXT, authorized_by TEXT !, affected_json TEXT, decided_at INTEGER !",
  effective_agent_config: "id TEXT pk, attempt_id TEXT !, config_hash TEXT !, snapshot_json TEXT !, requested_json TEXT, observed_json TEXT, diff_json TEXT",
  epoch_history: "epoch INTEGER pk, controller_node_id TEXT !, started_at INTEGER !, reason TEXT, revoked_prev TEXT",
  event: "seq INTEGER pk, id TEXT !, origin_node_id TEXT !, origin_seq INTEGER !, source_ts INTEGER !, received_ts INTEGER !, confidence TEXT !, prev_hash TEXT, hash TEXT, actor_json TEXT, action TEXT !, reason TEXT, permission_json TEXT, command_id TEXT, correlation_id TEXT, causation_id TEXT, entity_refs_json TEXT, result TEXT !, payload_json TEXT",
  evidence: "id TEXT pk, task_id TEXT !, level TEXT !, applicability TEXT !, applicability_reason TEXT, superseded_by TEXT, covers_paths_json TEXT, env_fingerprint TEXT, requirement_ids_json TEXT, contract_rev_id TEXT, source_commit TEXT, test_version TEXT, artifact_hash TEXT, node_id TEXT, thread_node_id TEXT, thread_id TEXT, profile_rev_ids TEXT, effective_config_hash TEXT, environment_json TEXT, command TEXT, started_at INTEGER, finished_at INTEGER, result TEXT !, log_ref TEXT, executor TEXT, limits TEXT, ref_state TEXT ! ='ok', ref_note TEXT, rev INTEGER ! =1",
  execution_attempt: "id TEXT pk, task_id TEXT !, assignment_id TEXT !, attempt_no INTEGER !, node_id TEXT !, host_id TEXT, thread_node_id TEXT, thread_id TEXT, provider_id TEXT, model TEXT, reasoning_level TEXT, environment_json TEXT, base_commit TEXT, head_commit TEXT, fence_epoch INTEGER !, fence_attempt INTEGER !, effective_config_id TEXT, execution_state TEXT !, late INTEGER ! =0, ref_state TEXT ! ='ok', ref_note TEXT, rev INTEGER ! =1",
  handoff: "id TEXT pk, task_id TEXT !, from_assignment_id TEXT !, to_assignment_id TEXT, reason TEXT !, task_rev INTEGER !, result_ref TEXT, context_bundle_id TEXT, expected_outputs_json TEXT !, acceptance_conditions_json TEXT !, state TEXT !, rev INTEGER ! =1",
  health_check: "name TEXT pk, state TEXT !, since INTEGER, detail_json TEXT, observed_at INTEGER",
  health_event: "id TEXT pk, name TEXT !, from_state TEXT, to_state TEXT !, detail_json TEXT, at INTEGER !",
  host_environment: "node_id TEXT pk !, host_id TEXT pk !, provider TEXT, env_mode TEXT !, isolation TEXT !, topology_checked INTEGER ! =0, method TEXT, evidence_level TEXT, at INTEGER !",
  inbox: "id TEXT pk, source TEXT !, source_key TEXT !, payload_json TEXT !, received_ts INTEGER !, processed_at INTEGER, result TEXT",
  knowledge_item: "id TEXT pk, scope TEXT !, kind TEXT !, statement TEXT !, status TEXT !, current_rev INTEGER ! =1, valid_until INTEGER, sdk_scope TEXT, revoked_at INTEGER, rev INTEGER ! =1",
  knowledge_link: "id TEXT pk, item_id TEXT !, task_id TEXT, requirement_id TEXT, context_bundle_id TEXT, kind TEXT !",
  knowledge_revision: "id TEXT pk, item_id TEXT !, rev_no INTEGER !, statement TEXT !, source TEXT, source_version TEXT, observed_at INTEGER, status TEXT !, author TEXT, change_reason TEXT",
  lease: "node_id TEXT pk, lease_id TEXT !, epoch INTEGER !, granted_at INTEGER, ttl_ms INTEGER !, renewed_seq INTEGER ! =0",
  mcp_binding: "id TEXT pk, connection_id TEXT !, node_id TEXT !, host_id TEXT, config_version INTEGER ! =1, availability TEXT !, process_ownership_json TEXT, discovered_json TEXT, health_json TEXT, credential_ref_resolved_on TEXT, rev INTEGER ! =1",
  mcp_connection: "id TEXT pk, name TEXT !, description TEXT, transport TEXT !, descriptor_json TEXT !, credential_ref TEXT, auth_json TEXT, protocol_version_pinned TEXT, owner_scope TEXT, rev INTEGER ! =1",
  meta: "key TEXT pk, value TEXT !",
  node_capability_snapshot: "id TEXT pk, node_id TEXT !, version INTEGER !, taken_at INTEGER !, fresh_until INTEGER, payload_json TEXT !, payload_hash TEXT !",
  outbox: "id TEXT pk, kind TEXT !, target_node_id TEXT, effect_class TEXT !, payload_json TEXT !, dedupe_key TEXT !, correlation_id TEXT, causation_id TEXT, fence_epoch INTEGER, fence_attempt INTEGER, state TEXT !, attempts INTEGER ! =0, next_at INTEGER, last_error TEXT, completed_at INTEGER",
  owner_credential: "id TEXT pk, kind TEXT !, public_key TEXT, kdf_params TEXT, revoked_at INTEGER",
  permission_grant: "id TEXT pk, subject TEXT !, permission TEXT !, scope_json TEXT, granted_by TEXT !, expires_at INTEGER, revoked_at INTEGER, rev INTEGER ! =1",
  plan_revision: "id TEXT pk, campaign_id TEXT !, rev_no INTEGER !, change_request_id TEXT, diff_json TEXT",
  product_contract_revision: "id TEXT pk, campaign_id TEXT !, rev_no INTEGER !, purpose TEXT, scope_json TEXT, exclusions_json TEXT, acceptance_json TEXT, status TEXT !, accepted_by_decision_id TEXT",
  project: "id TEXT pk, name TEXT !, kind TEXT, rev INTEGER ! =1",
  project_binding: "id TEXT pk, project_id TEXT !, node_id TEXT !, bb_project_id TEXT !, source_ref TEXT, base_commit TEXT, git_transport TEXT, repo_identity_hash TEXT, state TEXT !, ref_state TEXT ! ='ok', ref_note TEXT, rev INTEGER ! =1",
  question: "id TEXT pk, campaign_id TEXT !, addressee TEXT !, text TEXT !, options_json TEXT, recommendation TEXT, blocks_json TEXT, status TEXT !, expires_policy TEXT, rev INTEGER ! =1",
  release_candidate: "id TEXT pk, version TEXT !, commit TEXT !, artifacts_json TEXT, matrix_json TEXT, state TEXT !, rev INTEGER ! =1",
  release_candidate_evidence: "release_candidate_id TEXT pk !, evidence_id TEXT pk !",
  remote_dispatch: "dispatch_id TEXT pk, cluster_id TEXT !, assignment_id TEXT !, attempt_id TEXT !, epoch INTEGER !, fence_epoch INTEGER !, fence_attempt INTEGER !, correlation_id TEXT !, payload_hash TEXT !, side TEXT !, state TEXT !, thread_node_id TEXT, thread_id TEXT, last_error_code TEXT, settled_at INTEGER, ref_state TEXT ! ='ok', ref_note TEXT, rev INTEGER ! =1",
  requirement: "id TEXT pk, campaign_id TEXT !, code TEXT !, text TEXT !, status TEXT !, contract_rev_id TEXT, rev INTEGER ! =1",
  requirement_link: "id TEXT pk, requirement_id TEXT !, task_id TEXT, evidence_id TEXT, kind TEXT !",
  retry_policy: "scope TEXT pk, max_attempts INTEGER !, backoff_json TEXT, same_failure_limit INTEGER",
  skill_binding: "id TEXT pk, name TEXT !, description TEXT, source_json TEXT !, tree_hash TEXT !, version TEXT, revision TEXT, mode TEXT !, delivery TEXT !, body_json TEXT, snapshot_ref TEXT, rev INTEGER ! =1",
  special_assignment: "id TEXT pk, kind TEXT !, subject_json TEXT, state TEXT !, package_json TEXT, rev INTEGER ! =1",
  task: "id TEXT pk, campaign_id TEXT !, project_id TEXT !, parent_id TEXT, title TEXT !, phase TEXT !, availability TEXT !, block_reason TEXT, current_assignment_id TEXT, current_attempt_id TEXT, priority INTEGER ! =0, plan_rev INTEGER ! =0, rev INTEGER ! =1",
  task_dependency: "task_id TEXT pk !, depends_on_task_id TEXT pk !, kind TEXT pk !",
  team: "id TEXT pk, name TEXT !, description TEXT, rev INTEGER ! =1",
  team_membership: "id TEXT pk, profile_id TEXT !, team_id TEXT !, role_in_team TEXT, project_limits_json TEXT, since INTEGER, until INTEGER",
  tool_grant: "id TEXT pk, profile_revision_id TEXT !, binding_id TEXT !, kind TEXT !, name TEXT !, schema_hash TEXT, mode TEXT !, constraints_json TEXT, justification TEXT, expires_at INTEGER, rev INTEGER ! =1",
  upstream_candidate: "id TEXT pk, component_id TEXT !, commit_id TEXT !, summary TEXT, discovered_at INTEGER",
  upstream_component: "id TEXT pk, source_url TEXT !, subdir TEXT, baseline_commit TEXT, license_spdx TEXT, license_file_hash TEXT, imported_paths_json TEXT, variant TEXT !, local_patches_ref TEXT, rev INTEGER ! =1",
  upstream_decision: "id TEXT pk, candidate_id TEXT !, decision TEXT !, analysis_json TEXT, decided_by TEXT, accepted_in_release TEXT",
};

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

/**
 * Единственное исключение из «колонки аудита — последними»: event.hash_format добавлена миграцией 0012 (P3A-05c) через
 * ADD COLUMN — журнал только дополняется, таблица не пересоздаётся, а ADD COLUMN ставит колонку после колонок аудита.
 */
const AFTER_AUDIT: Record<string, string> = { event: ", hash_format INTEGER ! =1" };

const describeTable = (table: string): string =>
  st.port
    .all<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(
      `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table}')`,
    )
    .map((c) => `${c.name} ${c.type}${c.pk ? " pk" : ""}${c.notnull ? " !" : ""}${c.dflt_value !== null ? " =" + c.dflt_value : ""}`)
    .join(", ");

describe("колонки таблиц 0001 (литерал)", () => {
  it("в литерале 62 таблицы", () => {
    expect(Object.keys(EXPECTED_COLUMNS)).toHaveLength(62);
  });

  it.each(Object.entries(EXPECTED_COLUMNS))("%s", (table, expected) => {
    const actual = describeTable(table);
    const tail = AUDIT_TAIL + (AFTER_AUDIT[table] ?? "");
    expect(actual.endsWith(tail)).toBe(true);
    expect(actual.slice(0, -tail.length)).toBe(expected);
  });
});
