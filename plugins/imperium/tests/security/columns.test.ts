// P7-08b (16): у каждой текстовой колонки схемы есть решение об очистке; колонка без решения краснит тест.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createTestStorage } from "../support/sqlite-port.ts";

interface Decision {
  /** Очищается: класс «текст» — ссылки и отметки. */
  readonly text?: string;
  /** Очищается: класс «запись диагностики» — ещё и по именам полей. */
  readonly record?: string;
  /** Не переписывается (исполняется либо входит в хэш): значение отклоняет запись. */
  readonly guard?: string;
  /** Свободный текст возможен, но писателя в коде нет: карточка, вводящая писателя, переносит колонку выше. */
  readonly unwritten?: string;
  /** Свободного текста нет: идентификаторы, перечисления, хэши, коды, открытые ключи, числа в JSON. */
  readonly none: string;
}

const COLUMNS: Readonly<Record<string, Decision>> = {
  acceptance: { none: "id task_id by_identity result created_by" },
  adapter_capability: { none: "node_id surface detail sdk_version" },
  // P6A-10b: имя очищается; описание срез пишет пустым — P6A-10, вводя текст, переносит колонку в `text`.
  agent_profile: { text: "name", none: "id slug department description kind current_published_rev created_by" },
  agent_profile_revision: { guard: "body_json", none: "id profile_id state content_hash supersedes_rev created_by" },
  agent_profile_revision_source: { none: "revision_id role_id tools_json host_id provider_id model_id created_by" },
  agent_role: { text: "name name_key", none: "id department permissions_json created_by" },
  approval: { none: "command_id env_mode payload_hash nonce proof_kind outcome created_by" },
  approval_lockout: { none: "id created_by" },
  artifact: { unwritten: "scope", none: "id project_id task_id owner_node_id kind sha256 author created_by" },
  artifact_availability: { none: "artifact_id node_id state created_by" },
  assignment: { guard: "authority_json", unwritten: "offline_policy_json budget_json", none: "id task_id profile_revision_id assignee_node_id assignee_host_id context_bundle_id state created_by" },
  campaign: { text: "title goal", unwritten: "limits_json", none: "id project_id lead_profile_id state contract_rev_id created_by" },
  change_request: { text: "impact_json", none: "id campaign_id source_command_id kind state decision_id applied_contract_rev_id created_by" },
  check_result: { text: "criterion_text", none: "run_id criterion_id result reason evidence_id sha256 created_by" },
  check_run: { none: "run_id task_id attempt_id command_id candidate version_sources_json commit_sha created_by" },
  check_run_basis: { none: "subject_kind subject_id run_id created_by" },
  cluster: { none: "cluster_id controller_node_id state created_by" },
  cluster_node: {
    unwritten: "endpoint scopes_json",
    none: "node_id cluster_id role key_fingerprint identity_pubkey instance_uuid imperium_version bb_version sdk_version admission link_state credential_ref created_by",
  },
  code_graph: { text: "error_detail", guard: "payload_json", none: "project_id builder commit_sha error_code" },
  code_graph_cleanup: { none: "project_id host_id" },
  code_graph_job: { none: "project_id target_commit lease binding_id source_key host_id" },
  command_log: { record: "actor_json outcome_json", none: "command_id name created_by" },
  commissar_intervention: { unwritten: "reason observed_json", none: "id rule action result task_id attempt_id created_by" },
  context_bundle: { none: "id task_id assignment_id contract_rev_id manifest_hash state created_by" },
  context_bundle_entry: { guard: "source_id source_uri version commit hash scope author access summarizes", none: "id bundle_id kind category knowledge_status included created_by" },
  context_bundle_item: { unwritten: "source_uri author", none: "id bundle_id kind version commit hash scope access included created_by" },
  context_measure: { record: "usage_json", none: "id attempt_id bundle_id rotation_of created_by" },
  coordinator_session: { unwritten: "retired_reason ref_note", none: "id campaign_id thread_node_id thread_id state ref_state created_by" },
  criterion: { text: "text", none: "id task_id changed_by created_by" },
  criterion_check: { guard: "path expect_value", none: "criterion_id expect_kind created_by" },
  // К4 (T1575): команда критерия исполняется — не переписывается; вывод чужой и чистится по шаблонам и именам полей.
  criterion_command: { guard: "command", none: "criterion_id created_by" },
  check_command_output: { text: "command", record: "tail digest_json", none: "run_id criterion_id created_by" },
  decision: { text: "basis subject_json", none: "id campaign_id kind authorized_by affected_json created_by" },
  effective_agent_config: { guard: "snapshot_json requested_json observed_json diff_json", none: "id attempt_id config_hash created_by" },
  epoch_history: { unwritten: "reason", none: "controller_node_id revoked_prev created_by" },
  event: { guard: "correlation_id causation_id", record: "actor_json reason permission_json payload_json", none: "id origin_node_id confidence prev_hash hash action command_id entity_refs_json result created_by" },
  executor_identity: { none: "actor_id key_kind subject_key created_by" },
  evidence: {
    text: "command",
    guard: "covers_paths_json",
    unwritten: "applicability_reason ref_note",
    none: "id task_id level applicability superseded_by env_fingerprint environment_json log_ref limits requirement_ids_json contract_rev_id source_commit test_version artifact_hash node_id thread_node_id thread_id profile_rev_ids effective_config_hash result executor ref_state created_by",
  },
  execution_attempt: { unwritten: "environment_json ref_note", none: "id task_id assignment_id node_id host_id thread_node_id thread_id provider_id model reasoning_level base_commit head_commit effective_config_id execution_state ref_state created_by" },
  handoff: { unwritten: "reason result_ref expected_outputs_json acceptance_conditions_json", none: "id task_id from_assignment_id to_assignment_id context_bundle_id state created_by" },
  health_check: { unwritten: "detail_json", none: "name state created_by" },
  health_event: { unwritten: "detail_json", none: "id name from_state to_state created_by" },
  host_environment: { none: "node_id host_id provider env_mode isolation method evidence_level created_by" },
  inbox: { text: "payload_json", record: "result", none: "id source source_key created_by" },
  knowledge_item: { unwritten: "statement", none: "id scope kind status sdk_scope created_by" },
  knowledge_link: { none: "id item_id task_id requirement_id context_bundle_id kind created_by" },
  knowledge_revision: { unwritten: "statement source change_reason", none: "id item_id source_version status author created_by" },
  lease: { none: "node_id lease_id created_by" },
  live_run: { record: "report_json", none: "attempt_id campaign_id head basis requirements_json response_hash" },
  // PNG — непрозрачные данные владельца, проверяются до записи и выдаются по отдельному праву.
  live_shot: { none: "id attempt_id sha256 png" },
  mcp_binding: { unwritten: "process_ownership_json discovered_json health_json", none: "id connection_id node_id host_id availability credential_ref_resolved_on created_by" },
  mcp_connection: { unwritten: "name description descriptor_json auth_json", none: "id transport credential_ref protocol_version_pinned owner_scope created_by" },
  // В ключах расхода значение очищается при сохранении снимка. Прочие ключи meta хранят служебные значения.
  meta: { none: "key value created_by" },
  node_capability_snapshot: { unwritten: "payload_json", none: "id node_id payload_hash created_by" },
  node_key: { none: "fingerprint node_id public_key state created_by" },
  outbox: { guard: "payload_json correlation_id causation_id", record: "last_error", none: "id kind target_node_id effect_class dedupe_key state created_by" },
  outbox_origin: { none: "outbox_id origin_kind subject_kind subject_id command_id parent_outbox_id step node_id created_by" },
  owner_credential: { none: "id kind public_key kdf_params created_by" },
  permission_grant: { unwritten: "scope_json", none: "id subject permission granted_by created_by" },
  // К1 (T1575): тело версии, ключи плана, роли и команды исполняются буквально — не переписываются.
  pipeline: { text: "name", none: "id state created_by" },
  pipeline_card: { text: "label what verdict_text", record: "merge_json return_cause_json wait_params_json", guard: "plan_key role commands_json plan_json head_branch head_commit reviewed_head", none: "task_id campaign_id stage_key kind subject_task_id wait_reason verdict created_by review_response_hash rule_refs" },
  pipeline_check: { record: "report_json", guard: "commit_sha", none: "task_id run_id outcome created_by" },
  pipeline_run: { text: "prompt", record: "wait_params_json", guard: "branch author_json result_head merging_head main_thread rules_json", none: "campaign_id pipeline_id state stage_key limits_json result confirmed_stage_key wait_reason created_by" },
  pipeline_version: { guard: "body_json", none: "pipeline_id created_by" },
  plan_revision: { none: "id campaign_id change_request_id diff_json created_by" },
  product_contract_revision: { text: "purpose scope_json exclusions_json acceptance_json", none: "id campaign_id status accepted_by_decision_id created_by" },
  project: { text: "name", none: "id kind created_by" },
  // `source_ref` — адрес репозитория после разбора `storedAddress`: учётных данных в нём нет.
  project_binding: { unwritten: "ref_note", none: "id project_id node_id bb_project_id source_ref base_commit git_transport repo_identity_hash state ref_state created_by" },
  // T1577: каждый отчёт знакомства очищается при приёме (`maskSecrets`), карта собирается только из принятых.
  project_map: { text: "map_json", none: "project_id source_run_id binding_id source_key commit_sha stale_json" },
  review_finding: { text: "place problem need note rule_hint", none: "task_id state answered_by" },
  project_passport: { guard: "check_json run_json", none: "project_id updated_by" },
  project_rule: { text: "text", guard: "command", none: "project_id id state" },
  project_scheme: { guard: "scheme_json", none: "project_id" },
  project_scheme_proposal: { guard: "base_json scheme_json", none: "campaign_id project_id" },
  question: { guard: "id blocks_json", text: "text options_json recommendation", none: "campaign_id addressee status expires_policy created_by" },
  release_candidate: { unwritten: "artifacts_json matrix_json", none: "id version commit state created_by" },
  release_candidate_evidence: { none: "release_candidate_id evidence_id created_by" },
  remote_dispatch: { record: "last_error_code", unwritten: "ref_note", none: "dispatch_id cluster_id assignment_id attempt_id correlation_id payload_hash side state thread_node_id thread_id ref_state created_by" },
  requirement: { text: "code text", none: "id campaign_id status contract_rev_id created_by" },
  requirement_link: { none: "id requirement_id task_id evidence_id kind created_by" },
  retry_policy: { none: "scope backoff_json created_by" },
  skill_binding: { unwritten: "name description source_json body_json", none: "id tree_hash version revision mode delivery snapshot_ref created_by" },
  special_assignment: { unwritten: "subject_json package_json", none: "id kind state created_by" },
  task: { text: "title", none: "id campaign_id project_id parent_id phase availability block_reason current_assignment_id current_attempt_id created_by" },
  task_dependency: { none: "task_id depends_on_task_id kind created_by" },
  task_estimate: { text: "note", none: "task_id given_by_kind given_by_actor attempt_id work_type stages_json created_by" },
  team: { unwritten: "name description", none: "id created_by" },
  team_membership: { unwritten: "project_limits_json", none: "id profile_id team_id role_in_team created_by" },
  tool_grant: { unwritten: "constraints_json justification", none: "id profile_revision_id binding_id kind name schema_hash mode created_by" },
  tool_grant_stale: { none: "grant_id reason observed_hash created_by" },
  upstream_candidate: { text: "summary", none: "id component_id commit_id created_by" },
  upstream_component: { guard: "source_url subdir imported_paths_json local_patches_ref", none: "id baseline_commit license_spdx license_file_hash variant created_by" },
  upstream_decision: { guard: "accepted_in_release", text: "analysis_json", none: "id candidate_id decision decided_by created_by" },
};

const names = (list: string | undefined): string[] => (list === undefined ? [] : list.split(" "));

/** Без таблиц самого хоста (`_bb_…`): в них плагин не пишет. */
function schema(): Record<string, string[]> {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const tables = st.port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_bb_'");
  const found = tables.map(({ name }) => {
    const columns = st.port.all<{ name: string }>(`SELECT name FROM pragma_table_info('${name}') WHERE upper(type) LIKE '%TEXT%'`);
    return [name, columns.map((column) => column.name).sort()] as const;
  });
  st.close();
  return Object.fromEntries(found.filter(([, columns]) => columns.length > 0));
}

/** Колонки, которые называет хотя бы один `INSERT` либо `UPDATE … SET` в продуктовом коде. */
function written(): Set<string> {
  const root = new URL("../../src/", import.meta.url);
  const found = new Set<string>();
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.ts$/.test(file) && !/\.test\.ts$|migrations/.test(file));
  for (const file of files) {
    const code = readFileSync(new URL(file, root), "utf8");
    for (const [, table, list] of code.matchAll(/INSERT (?:OR \w+ )?INTO (\w+) ?\(([\w\s,]+)\)/g)) {
      for (const column of list!.split(",")) found.add(`${table}.${column.trim()}`);
    }
    for (const [, table, list] of code.matchAll(/UPDATE (\w+) SET ([^"`]+?)(?: WHERE|["`])/g)) {
      // Обнуление (`= NULL`) писателем текста не считается.
      for (const [, column] of list!.matchAll(/(\w+)\s*=(?!\s*NULL)/g)) found.add(`${table}.${column}`);
    }
  }
  return found;
}

describe("P7-08b (16): решение по каждой текстовой колонке", () => {
  it("перечень совпадает со схемой, колонка названа ровно один раз", () => {
    const listed = Object.fromEntries(
      Object.entries(COLUMNS).map(([table, d]) => [table, [d.text, d.record, d.guard, d.unwritten, d.none].flatMap(names).sort()]),
    );
    expect(listed).toEqual(schema());
  });

  it("у колонок «писателя нет» писателя в коде действительно нет", () => {
    const found = written();
    expect(found.has("task.title")).toBe(true);
    const appeared = Object.entries(COLUMNS).flatMap(([table, d]) => names(d.unwritten).map((column) => `${table}.${column}`)).filter((column) => found.has(column));
    expect(appeared).toEqual([]);
  });
});
