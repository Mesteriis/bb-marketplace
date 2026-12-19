// Схемы сущностей domain: все колонки data-schema.md §2–§3 (§0a.6).
import { describe, expect, it } from "vitest";
import {
  AssignmentSchema,
  ExecutionAttemptSchema,
  HandoffSchema,
  TaskDependencySchema,
  TaskSchema,
} from "./index.ts";

const audit = { created_at: 1_700_000_000_000, updated_at: 1_700_000_000_001, created_by: "u1" };

const task = {
  id: "T1", campaign_id: "C1", project_id: "P1", parent_id: null, title: "Заголовок",
  phase: "work", availability: "blocked", block_reason: "dependency_open",
  current_assignment_id: null, current_attempt_id: null, priority: 2, plan_rev: 0, rev: 1, ...audit,
};
const dep = { task_id: "T1", depends_on_task_id: "T2", kind: "blocks", ...audit };
const attempt = {
  id: "A1", task_id: "T1", assignment_id: "S1", attempt_no: 1, node_id: "n1", host_id: null,
  thread_node_id: null, thread_id: null, provider_id: "claude-code", model: "claude-sonnet-5-5",
  reasoning_level: "high", environment_json: "{}", base_commit: "abc", head_commit: null,
  fence_epoch: 3, fence_attempt: 1, effective_config_id: null, execution_state: "running",
  late: false, ref_state: "ok", ref_note: null, rev: 1, ...audit,
};
const assignment = {
  id: "S1", task_id: "T1", profile_revision_id: "R1", assignee_node_id: "n1", assignee_host_id: null,
  context_bundle_id: null, authority_json: "{}", offline_policy_json: "{}", budget_json: "{}",
  state: "offered", retry_on_absence: false, side_effecting: true, epoch: 1, rev: 1, ...audit,
};
const handoff = {
  id: "H1", task_id: "T1", from_assignment_id: "S1", to_assignment_id: null, reason: "смена исполнителя",
  task_rev: 1, result_ref: null, context_bundle_id: null, expected_outputs_json: "[]",
  acceptance_conditions_json: "[]", state: "awaiting_acceptance", rev: 1, ...audit,
};

type Schema = { safeParse: (v: unknown) => { success: boolean } };
function suite(name: string, schema: Schema, good: Record<string, unknown>, required: string[], bad: [string, unknown][]) {
  describe(name, () => {
    it("полная корректная запись принята", () => {
      expect(schema.safeParse(good).success).toBe(true);
    });
    it.each(required)("без обязательной колонки %s — отказ", (key) => {
      const { [key]: _drop, ...rest } = good;
      expect(schema.safeParse(rest).success).toBe(false);
    });
    it.each(bad)("%s = %j — отказ", (key, value) => {
      expect(schema.safeParse({ ...good, [key]: value }).success).toBe(false);
    });
    it("лишний ключ — отказ", () => {
      expect(schema.safeParse({ ...good, surprise: 1 }).success).toBe(false);
    });
    it("не объект — отказ", () => {
      expect(schema.safeParse(null).success).toBe(false);
      expect(schema.safeParse("x").success).toBe(false);
    });
  });
}

const auditRequired = ["created_at", "updated_at", "created_by"];
const auditBad: [string, unknown][] = [["created_at", -1], ["created_at", 1.5], ["updated_at", "x"], ["created_by", ""]];

suite("TaskSchema", TaskSchema, task,
  ["id", "campaign_id", "project_id", "title", "phase", "availability", "priority", "plan_rev", "rev", ...auditRequired],
  [["phase", "done"], ["phase", "toString"], ["availability", "bogus"], ["block_reason", "bogus"], ["rev", 0], ["rev", -1], ["rev", 1.5],
   ["plan_rev", -1], ["priority", 1.5], ["title", ""], ["id", ""], ["campaign_id", ""], ["project_id", ""], ...auditBad]);
describe("пустые и пробельные ссылки (§0a.6 п.5)", () => {
  const refs: [Schema, Record<string, unknown>, string][] = [
    [TaskSchema, task, "parent_id"], [TaskSchema, task, "current_assignment_id"], [TaskSchema, task, "current_attempt_id"],
    [ExecutionAttemptSchema, attempt, "host_id"], [ExecutionAttemptSchema, attempt, "provider_id"], [ExecutionAttemptSchema, attempt, "effective_config_id"], [ExecutionAttemptSchema, attempt, "ref_note"],
    [AssignmentSchema, assignment, "assignee_host_id"], [AssignmentSchema, assignment, "context_bundle_id"],
    [HandoffSchema, handoff, "to_assignment_id"], [HandoffSchema, handoff, "result_ref"], [HandoffSchema, handoff, "context_bundle_id"],
  ];
  it.each(refs)("%#: пустая строка и пробелы в %s отвергаются, null и отсутствие — нет", (schema, good, key) => {
    expect(schema.safeParse({ ...good, [key]: "" }).success, `${key}=""`).toBe(false);
    expect(schema.safeParse({ ...good, [key]: "   " }).success, `${key}=пробелы`).toBe(false);
    expect(schema.safeParse({ ...good, [key]: null }).success, `${key}=null`).toBe(true);
    const { [key]: _drop, ...rest } = good;
    expect(schema.safeParse(rest).success, `без ${key}`).toBe(true);
    expect(schema.safeParse({ ...good, [key]: "x1" }).success, `${key}=значение`).toBe(true);
  });
  it("обязательные идентификаторы из пробелов отвергаются", () => {
    expect(TaskSchema.safeParse({ ...task, project_id: "  " }).success).toBe(false);
    expect(ExecutionAttemptSchema.safeParse({ ...attempt, node_id: " " }).success).toBe(false);
    expect(ExecutionAttemptSchema.safeParse({ ...attempt, thread_node_id: " ", thread_id: "th1" }).success).toBe(false);
    expect(AssignmentSchema.safeParse({ ...assignment, assignee_node_id: "\t" }).success).toBe(false);
  });
});

describe("TaskSchema: пара (availability, block_reason) по §0a.3", () => {
  it("runnable без причины принято, с причиной — отказ", () => {
    expect(TaskSchema.safeParse({ ...task, availability: "runnable", block_reason: null }).success).toBe(true);
    expect(TaskSchema.safeParse({ ...task, availability: "runnable", block_reason: "dependency_open" }).success).toBe(false);
  });
  it("blocked без причины и пауза с чужой причиной — отказ", () => {
    expect(TaskSchema.safeParse({ ...task, block_reason: null }).success).toBe(false);
    expect(TaskSchema.safeParse({ ...task, availability: "paused", block_reason: "paused_by_owner" }).success).toBe(true);
    expect(TaskSchema.safeParse({ ...task, availability: "paused", block_reason: "dependency_open" }).success).toBe(false);
    expect(TaskSchema.safeParse({ ...task, availability: "waiting_decision", block_reason: "decision_pending" }).success).toBe(true);
  });
});

suite("TaskDependencySchema", TaskDependencySchema, dep,
  ["task_id", "depends_on_task_id", "kind", ...auditRequired],
  [["task_id", ""], ["depends_on_task_id", ""], ["kind", ""], ...auditBad]);

suite("ExecutionAttemptSchema", ExecutionAttemptSchema, attempt,
  ["id", "task_id", "assignment_id", "attempt_no", "node_id", "fence_epoch", "fence_attempt", "execution_state", "late", "ref_state", "rev", ...auditRequired],
  [["ref_state", "gone"], ["ref_state", "toString"], ["ref_state", null], ["ref_note", ""], ["execution_state", "succeeded"], ["execution_state", "toString"], ["attempt_no", 0], ["attempt_no", 1.5], ["fence_epoch", -1], ["fence_attempt", -1],
   ["fence_epoch", "10"], ["late", 1], ["late", "no"], ["rev", 0], ["node_id", ""], ...auditBad]);
describe("ExecutionAttemptSchema: привязка треда", () => {
  it("тред — только парой nodeId+threadId", () => {
    expect(ExecutionAttemptSchema.safeParse({ ...attempt, thread_node_id: "n1", thread_id: "th1" }).success).toBe(true);
    expect(ExecutionAttemptSchema.safeParse({ ...attempt, thread_node_id: null, thread_id: "th1" }).success).toBe(false);
    expect(ExecutionAttemptSchema.safeParse({ ...attempt, thread_node_id: "n1", thread_id: null }).success).toBe(false);
  });
});

suite("AssignmentSchema", AssignmentSchema, assignment,
  ["id", "task_id", "profile_revision_id", "assignee_node_id", "authority_json", "state", "retry_on_absence", "side_effecting", "epoch", "rev", ...auditRequired],
  [["state", "done"], ["state", "toString"], ["epoch", -1], ["epoch", 1.5], ["rev", 0], ["retry_on_absence", "no"], ["side_effecting", 1],
   ["profile_revision_id", ""], ["assignee_node_id", ""], ...auditBad]);

suite("HandoffSchema", HandoffSchema, handoff,
  ["id", "task_id", "from_assignment_id", "reason", "task_rev", "expected_outputs_json", "acceptance_conditions_json", "state", "rev", ...auditRequired],
  [["state", "done"], ["state", "toString"], ["reason", ""], ["task_rev", 0], ["task_rev", 1.5], ["rev", 0], ["from_assignment_id", ""], ...auditBad]);
