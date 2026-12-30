// T996. Единый срез поставщиков по задаче, в момент команды. Пустые массивы
// допустимы только в подтверждённой полной выборке. Секреты в срез не входят.
import { z } from "zod";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { TaskRow } from "./shared.ts";

const id = z.string().regex(/^\S(?:.*\S)?$/);
const count = z.number().int().nonnegative();
const ids = z.array(id).refine(values => new Set(values).size === values.length);
const path = id.refine(value => !value.includes("\\") && value.split("/").every(part => part && part !== "." && part !== ".."));
const resources = { models: ids, skills: ids, tools: ids, mechanisms: ids, config: ids, context: ids };
const schema = z.strictObject({
  complete: z.literal(true), at: count, task: id, project: id, campaign: id, rev: count,
  assignment: id.nullable(), attempt: id.nullable(),
  candidates: z.array(z.strictObject({ id, assignment: id.nullable() })),
  writes: z.array(path), occupied: z.array(z.strictObject({ owner: id, path })),
  node: z.strictObject({
    id, lastSeen: count, ttl: count.positive(), min: count, max: count, drain: z.enum(["none", "requested"]),
  }).nullable(),
  controller: z.strictObject({ id, role: z.enum(["controller", "participant"]), until: count }),
  required: z.strictObject({ ...resources, revision: id.nullable(), protocol: count, actions: ids, approvals: ids, auth: ids }),
  available: z.strictObject(resources),
  rules: z.array(z.strictObject({ action: id, effect: z.enum(["allow", "deny"]) })),
  credentials: z.array(z.strictObject({ id, until: count })),
  pools: z.array(z.strictObject({ id, limit: count, spent: count, reserved: count, complete: z.literal(true) })),
  questions: z.array(z.strictObject({ id, blocks: ids, state: z.enum(["open", "answered", "expired", "superseded"]) })),
  approvals: z.array(z.strictObject({ task: id, action: id, state: z.enum(["pending", "approved", "denied"]) })),
  acceptance: z.array(z.strictObject({ task: id, rev: count, state: z.enum(["requested", "accepted", "rejected"]) })),
});

export type RawResume = z.infer<typeof schema>;
export type ResumeSource = (reader: SqlReader, task: TaskRow, now: number) => RawResume | undefined;

function dataField(value: object, key: PropertyKey) {
  const field = Object.getOwnPropertyDescriptor(value, key);
  return typeof key === "string" && field?.enumerable === true && "value" in field && ownData(field.value);
}

function ownData(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
  if (array && Reflect.ownKeys(value).length !== value.length + 1) return false;
  return Reflect.ownKeys(value).every(key => (array && key === "length") || dataField(value, key));
}

function sameScope(data: RawResume, task: TaskRow, now: number) {
  return data.at === now && data.task === task.id && data.rev === task.rev
    && data.project === task.project_id && data.campaign === task.campaign_id
    && data.assignment === task.current_assignment_id && data.attempt === task.current_attempt_id;
}

function consistent(data: RawResume) {
  const relevant = (action: string) => data.required.actions.includes(action);
  return data.required.approvals.every(action => data.approvals.some(a => a.action === action))
    && data.required.approvals.every(relevant)
    && data.questions.every(q => q.blocks.includes(data.task))
    && data.approvals.every(a => a.task === data.task && data.required.approvals.includes(a.action))
    && data.acceptance.every(a => a.task === data.task && a.rev === data.rev)
    && data.rules.every(r => relevant(r.action))
    && data.required.auth.every(key => data.credentials.some(c => c.id === key))
    && data.credentials.every(c => data.required.auth.includes(c.id));
}

function unique(data: RawResume) {
  const distinct = (rows: { id: string }[]) => new Set(rows.map(r => r.id)).size === rows.length;
  return distinct(data.pools) && distinct(data.candidates) && distinct(data.credentials) && distinct(data.questions)
    && new Set(data.rules.map(r => r.action)).size === data.rules.length
    && data.acceptance.length <= 1
    && new Set(data.approvals.map(a => a.action)).size === data.approvals.length;
}

export function parseResume(raw: unknown, task: TaskRow, now: number) {
  if (!ownData(raw)) return undefined;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  if (!sameScope(data, task, now) || !consistent(data) || !unique(data)) return undefined;
  if (data.node && (data.node.min > data.node.max || data.node.lastSeen > now)) return undefined;
  return data;
}
