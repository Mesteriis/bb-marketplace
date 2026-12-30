// P3B-04, T203 F-09: каждый код отказа операций задач и кампаний есть в области ключей `application` и имеет русскую строку.
// Лежит в `tests/`: чтение исходников и каталога интерфейса запрещено внутри `src/core` (tests/architecture.test.ts).
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_KEYS } from "../src/core/i18n/keys.ts";
import { APPLICATION_KEYS } from "../src/core/i18n/keys/application.ts";
import { APPLICATION_RU } from "../src/ui/i18n/ru/application.ts";
import { OPERATION_ERROR_CODES } from "../src/core/application/ops/codes.ts";

const CODES = [
  "scope_required", "scope_mismatch", "invalid_payload", "change_stale", "change_damaged", "task_not_found", "campaign_not_found", "campaign_completed", "campaign_paused",
  "campaign_state_invalid", "task_closed", "transition_denied", "transition_not_available", "change_request_required",
  "self_acceptance_denied", "acceptance_not_permitted", "pipeline_managed", "verdict_required", "tester_scope",
  "acceptance_requires_criteria", "acceptance_requires_evidence", "acceptance_candidate_changed", "acceptance_shown_changed", "acceptance_requires_review", "acceptance_open_subtask",
  "attempt_still_open", "nothing_to_stop", "attempt_mismatch", "attempt_not_creatable", "executor_unresolved", "task_has_owner", "frozen", "paused_by_owner", "paused_unverified", "task_not_paused",
  "pause_thread_mismatch", "pause_origin_missing",
  "invalid_estimate",
  // P3B-04g
  "dependency_not_found", "dependency_replace_not_allowed", "dependency_target_invalid", "dependency_cycle", "task_graph_corrupt",
  "limit_exceeded", "core_unavailable",
  // P3B-09
  "project_not_found", "project_anchor_invalid", "binding_exists", "binding_bound_elsewhere", "binding_not_active", "node_not_bindable", "repo_facts_unavailable", "repo_facts_stale", "repo_identity_unavailable", "repo_mismatch", "base_commit_unavailable", "project_name_invalid", "scheme_map_required", "scheme_already_running", "project_busy", "introduction_unavailable", "introduction_binding_lost", "inventory_too_large", "git_unavailable", "no_commits", "too_many_files",
  // P5-09
  "project_not_bound", "owner_required", "draft_exists", "immutable_revision", "requirement_conflict", "history_invalid",
  // P31-05b
  "not_standalone", "node_identity_pending", "node_key_missing", "node_state_conflict", "fingerprint_mismatch", "already_admitted",
  // P3B-15
  "team_limits_conflict", "team_limits_invalid", "permission_mode_invalid", "launch_project_unbound", "launch_settings_conflict",
  // P3D-10
  "journal_down", "threads_read_missing", "not_ready", "attempt_exists", "task_not_ready", "task_blocked", "assignment_missing", "node_not_local", "profile_not_published", "executor_not_attested", "host_required", "host_not_allowed", "project_not_allowed", "workspace_unsupported", "launch_limit_reached", "launch_not_prepared", "preflight_unverified", "model_unavailable", "mcp_unavailable", "bundle_unavailable", "capacity_unavailable", "enforcement_unavailable", "invalid_binding", "skill_conflict", "skill_missing", "dependency_unsatisfied", "brief_too_large",
  // P3D-01d
  "boot_changed", "node_not_admitted", "already_released", "pending_changed",
  // P7-14
  "criteria_locked", "criterion_not_found", "task_not_in_review", "criteria_missing", "attempt_missing", "requirement_missing", "check_not_prepared", "separation_violation",
  // P6A-10b
  "role_name_taken", "role_not_found", "profile_not_found", "profile_archived", "department_change_denied", "source_required", "host_unknown", "rights_outside_template", "revision_not_draft", "revision_mismatch", "catalog_unavailable", "validation_failed", "grant_expand_required", "grant_mismatch",
  // 5.6
  "settings_changed", "server_not_approved", "trial_unavailable", "trial_busy",
  "profile_busy", "profile_assigned", "profile_pipeline_required", "profile_run_required",
  // К8 (T1575)
  "pipeline_not_found", "pipeline_archived", "text_too_large", "run_state_conflict", "review_selection_changed", "stage_not_found", "stage_ahead", "card_not_found", "card_not_waiting", "profile_unavailable",
  "run_not_ready", "choice_required", "choice_not_expected", "note_required", "handoff_failed", "source_invalid", "merge_dirty", "merge_busy", "merge_pending", "merge_conflict", "merge_filter_required", "merge_incomplete",
  "result_shown_changed", "result_unverified", "request_branch_missing", "host_unavailable", "merge_failed",
  "pipeline_invalid", "verifier_same_model", "pipeline_has_runs", "version_conflict", "name_taken",
];

describe("коды отказа (T203 F-09)", () => {
  it("перечень кодов равен литералу карточки", () => {
    expect([...OPERATION_ERROR_CODES]).toEqual(CODES);
  });
  it("у каждого кода есть ключ error.<код> в области application, русская строка и ключ в общем каталоге", () => {
    for (const code of CODES) {
      const key = `error.${code}`;
      expect(APPLICATION_KEYS as readonly string[], key).toContain(key);
      expect(ALL_KEYS as readonly string[], key).toContain(key);
      expect((APPLICATION_RU as Record<string, string>)[key]?.trim().length, key).toBeGreaterThan(0);
    }
  });
  it("исходники операций бросают только коды перечня, и каждый код перечня где-то используется", () => {
    // P3B-07: операции оценки лежат в application/forecast и пользуются тем же перечнем.
    const dirs = ["../src/core/application/ops/", "../src/core/application/forecast/", "../src/core/application/projects/", "../src/core/application/team/"].map((path) => new URL(path, import.meta.url));
    const text = dirs.flatMap((dir) => readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "codes.ts" && f !== "register.ts")
      .map((f) => readFileSync(new URL(f, dir), "utf8"))).join("\n");
    const thrown = [...text.matchAll(/\breject(?:Temporary)?\("([a-z_]+)"/g)].map((m) => m[1] as string);
    expect(thrown.length).toBeGreaterThan(20);
    for (const code of thrown) expect(CODES, code).toContain(code);
    for (const code of CODES) expect(text, code).toContain(`"${code}"`);
  });
});
