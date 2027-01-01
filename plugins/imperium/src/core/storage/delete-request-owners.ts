import { jsonPointsInto, jsonRefColumns, REQUEST_JSON_REFS, type JsonRef } from "./delete-request-json-refs.ts";
import type { SqlReader, SqlValue } from "./sql-port.ts";

type Fields = Readonly<Record<string, string>>;
type Rule = readonly [table: string, via: Fields, named?: Fields, refs?: Fields];
export type Owners = Set<string>;
type Index = Map<string, Owners>;

// via — принадлежность строки, named — её идентификаторы, refs — ссылки без передачи принадлежности.
export const REQUEST_RULES = [
  ["pipeline_run", { campaign_id: "campaign" }, { campaign_id: "pipeline_run", main_thread: "thread" }],
  ["project_scheme_proposal", { campaign_id: "campaign" }],
  ["coordinator_session", { campaign_id: "campaign" }, { id: "coordinator_session", thread_id: "thread" }],
  ["task", { campaign_id: "campaign" }, { id: "task" }, { parent_id: "task", current_assignment_id: "assignment", current_attempt_id: "execution_attempt" }],
  ["pipeline_card", { campaign_id: "campaign", task_id: "task" }, { task_id: "pipeline_card" }, { subject_task_id: "task" }],
  ["review_finding", { task_id: "pipeline_card" }, {}, { answered_by: "pipeline_card" }],
  ["requirement", { campaign_id: "campaign" }, { id: "requirement" }, { contract_rev_id: "product_contract_revision" }],
  ["product_contract_revision", { campaign_id: "campaign" }, { id: "product_contract_revision" }, { accepted_by_decision_id: "decision" }],
  ["decision", { campaign_id: "campaign" }, { id: "decision" }],
  ["change_request", { campaign_id: "campaign" }, { id: "change_request", source_command_id: "command" }, { decision_id: "decision", applied_contract_rev_id: "product_contract_revision" }],
  ["plan_revision", { campaign_id: "campaign" }, { id: "plan_revision" }, { change_request_id: "change_request" }],
  ["question", { campaign_id: "campaign" }, { id: "question" }],
  ["assignment", { task_id: "task" }, { id: "assignment" }, { context_bundle_id: "context_bundle" }],
  ["execution_attempt", { task_id: "task", assignment_id: "assignment" }, { id: "execution_attempt", thread_id: "thread", effective_config_id: "effective_agent_config" }],
  ["live_run", { campaign_id: "pipeline_run", attempt_id: "execution_attempt" }, { attempt_id: "live_run" }],
  ["live_shot", { attempt_id: "live_run" }, { id: "live_shot" }],
  ["remote_dispatch", { attempt_id: "execution_attempt", assignment_id: "assignment" }, { dispatch_id: "remote_dispatch", thread_id: "thread" }],
  ["criterion", { task_id: "task" }, { id: "criterion" }],
  ["evidence", { task_id: "task" }, { id: "evidence" }, { contract_rev_id: "product_contract_revision", superseded_by: "evidence" }],
  ["check_run", { task_id: "task", attempt_id: "execution_attempt" }, { run_id: "check_run", command_id: "command" }],
  ["context_bundle", { task_id: "task", assignment_id: "assignment" }, { id: "context_bundle" }, { contract_rev_id: "product_contract_revision" }],
  ["artifact", { task_id: "task" }, { id: "artifact" }],
  ["handoff", { task_id: "task" }, { id: "handoff" }, { from_assignment_id: "assignment", to_assignment_id: "assignment", context_bundle_id: "context_bundle" }],
  ["acceptance", { task_id: "task" }, { id: "acceptance" }],
  ["commissar_intervention", { task_id: "task", attempt_id: "execution_attempt" }, { id: "commissar_intervention" }],
  ["effective_agent_config", { attempt_id: "execution_attempt", id: "effective_agent_config" }],
  ["pipeline_check", { task_id: "task" }, {}, { run_id: "check_run" }],
  ["criterion_check", { criterion_id: "criterion" }],
  ["criterion_command", { criterion_id: "criterion" }],
  ["check_command_output", { run_id: "check_run", criterion_id: "criterion" }],
  ["check_result", { run_id: "check_run", criterion_id: "criterion", evidence_id: "evidence" }],
  ["context_bundle_entry", { bundle_id: "context_bundle" }],
  ["context_bundle_item", { bundle_id: "context_bundle" }],
  ["context_measure", { attempt_id: "execution_attempt", bundle_id: "context_bundle" }],
  ["artifact_availability", { artifact_id: "artifact" }],
  ["release_candidate_evidence", { evidence_id: "evidence" }],
  // Зависимость принадлежит задаче, у которой она объявлена. Ссылка другой заявки остаётся её записью.
  ["task_dependency", { task_id: "task" }, {}, { depends_on_task_id: "task" }],
  ["task_estimate", { task_id: "task", attempt_id: "execution_attempt" }],
  ["requirement_link", { requirement_id: "requirement" }, {}, { task_id: "task", evidence_id: "evidence" }],
  ["knowledge_link", { task_id: "task", requirement_id: "requirement", context_bundle_id: "context_bundle" }],
] as const satisfies readonly Rule[];

export const REQUEST_TABLES = REQUEST_RULES.map(([table]) => table);

function identity(type: string, id: string): string {
  return type + "\0" + id;
}

export function tagged(index: Index, type: string, value: unknown): Owners {
  if (typeof value !== "string") return new Set();
  const id = type === "thread" && value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : value;
  return index.get(identity(type, id)) ?? new Set();
}

export function attach(index: Index, type: string, id: unknown, owners: Owners) {
  if (typeof id !== "string" || !id || !owners.size) return;
  const key = identity(type, id);
  index.set(key, combined(index.get(key) ?? new Set(), owners));
}

export function combined(...sets: readonly Owners[]): Owners {
  return new Set(sets.flatMap(owners => [...owners]));
}

export function ownedFields(index: Index, input: Readonly<Record<string, unknown>>, types: Fields): Owners {
  return combined(...Object.entries(types).map(([field, type]) => tagged(index, type, input[field])));
}

export const REQUEST_PROJECT_TABLES: ReadonlySet<string> = new Set(["task", "artifact", "project_scheme_proposal"]);
export const CAMPAIGN_REFS = { contract_rev_id: "product_contract_revision" };

type Row = Record<string, SqlValue> & { rid: number };
type Owned = { rid: number; owners: Owners };

function loadRows(reader: SqlReader, table: string, fields: string[]) {
  return reader.all<Row>(`SELECT rowid AS rid,${[...new Set(fields)].join(",")} FROM ${table}`);
}

function registerRows(index: Index, rows: Row[], via: Fields, named: Fields): Owned[] {
  return rows.map(row => {
    const owners = ownedFields(index, row, via);
    for (const [column, type] of Object.entries(named)) attach(index, type, row[column], owners);
    return { rid: row.rid, owners };
  });
}

type References = { row: Readonly<Record<string, SqlValue>>; owners: Owners; fields: Fields; json: readonly JsonRef[] };

function pointsInto(index: Index, { row, fields, json }: References, campaign: string): boolean {
  const matches = (type: string, id: unknown) => tagged(index, type, id).has(campaign);
  return Object.entries(fields).some(([column, type]) => matches(type, row[column])) || jsonPointsInto(row, json, matches);
}

function outside(owners: Owners, selected: ReadonlySet<string>): boolean {
  return owners.size !== 1 || !selected.has(owners.values().next().value!);
}

export function linksOf(reader: SqlReader) {
  const index: Index = new Map();
  const campaigns = loadRows(reader, "campaign", ["id", "project_id", ...Object.keys(CAMPAIGN_REFS)]);
  const projects = new Map(campaigns.map(({ id, project_id }) => [id, project_id]));
  for (const { id } of campaigns) if (typeof id === "string") attach(index, "campaign", id, new Set([id]));
  const rows = new Map<string, Owned[]>();
  const references: References[] = campaigns.map(row => ({
    row, owners: tagged(index, "campaign", row.id), fields: CAMPAIGN_REFS, json: [],
  }));
  const projectChecks: Array<{ project: SqlValue | undefined; owners: Owners }> = [];

  for (const [table, via, named = {}, refs = {}] of REQUEST_RULES as readonly Rule[]) {
    const hasProject = REQUEST_PROJECT_TABLES.has(table);
    const json = REQUEST_JSON_REFS[table] ?? [];
    const fields = [...Object.keys(via), ...Object.keys(named), ...Object.keys(refs), ...jsonRefColumns(json)];
    if (hasProject) fields.push("project_id");
    const records = loadRows(reader, table, fields);
    const owned = registerRows(index, records, via, named);
    rows.set(table, owned);
    records.forEach((row, i) => {
      const { owners } = owned[i]!;
      if (hasProject) projectChecks.push({ project: row.project_id, owners });
      if (Object.keys(refs).length || json.length) references.push({ row, owners, fields: refs, json });
    });
  }

  return { index, rows, conflict(campaign: string, selected: ReadonlySet<string>, extra: readonly References[]) {
    const incoming = (ref: References) => outside(ref.owners, selected) && pointsInto(index, ref, campaign);
    const recordedProject = projects.get(campaign);
    return projectChecks.some(({ project, owners }) => owners.has(campaign) && recordedProject != null && project != null && recordedProject !== project)
      || references.some(incoming) || extra.some(incoming);
  } };
}
