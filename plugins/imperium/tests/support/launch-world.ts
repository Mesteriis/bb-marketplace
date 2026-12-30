// Мир сквозного литерала P3D-10: допущенный узел `n1`, проект `p1`, привязанный к `bbp1`, активная кампания `c1` с
// требованием, задача `t1` в `ready` (ревизия 6), назначение `as1` на host `h1` с опубликованной ревизией профиля `pr1`.
import { validRevisionRaw, setIn } from "../../src/core/organization/fixtures.ts";
import { AgentProfileRevisionSchema, contentHash } from "../../src/core/organization/revision.ts";
import { appendEvent } from "../../src/core/storage/journal.ts";
import type { Tx } from "../../src/core/storage/unit-of-work.ts";

export interface RevisionOver {
  readonly id?: string;
  readonly state?: string;
  /** Правки тела по пути `a.b.c`. */
  readonly set?: Readonly<Record<string, unknown>>;
}

/** Хэш тела, каким его сверяет проверенное чтение ревизии; у тела вне схемы — любой. */
const hashOf = (body: Record<string, unknown>): string => {
  const parsed = AgentProfileRevisionSchema.safeParse({ ...body, content_hash: "a".repeat(64) });
  return parsed.success ? contentHash(parsed.data) : "a".repeat(64);
};

/** Строки профиля и его ревизии `pr1`-вида: тело из фикстуры, права — по умолчанию `result.report` и `task.update`. */
export function seedRevision(tx: Tx, over: RevisionOver = {}): void {
  const body = validRevisionRaw();
  const id = over.id ?? "pr1";
  const profile = `profile-${id}`;
  const patch: Record<string, unknown> = {
    id, profile_id: profile, state: over.state ?? "published", "model.provider_id": "claude-code", "execution.hosts": ["h1"],
    "knowledge.limits.brief_chars": 20_000, "authority.permissions": [{ action: "result.report" }, { action: "task.update" }], ...over.set,
  };
  for (const [path, value] of Object.entries(patch)) setIn(body, path, value);
  tx.run(
    "INSERT OR IGNORE INTO agent_profile (id, name, slug, department, kind, archived, created_at, updated_at, created_by) VALUES (?, ?, ?, 'mechanicus', 'specialist', 0, 1, 1, 'seed')",
    [profile, profile, profile],
  );
  tx.run(
    "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES (?, ?, 1, ?, ?, ?, 1, 1, 'seed')",
    [id, profile, over.state ?? "published", hashOf(body), JSON.stringify(body)],
  );
}

export function seedMeta(tx: Tx): void {
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key!, value!]);
  }
}

export interface TaskSeed {
  readonly task?: string;
  readonly assignment?: string;
  readonly host?: string | null;
  readonly node?: string;
  readonly revision?: string;
}

/** Задача в `ready` с назначением в `offered` и событием назначения (по нему сверяется привязка проекта). */
export function seedAssignedTask(tx: Tx, seed: TaskSeed = {}): void {
  const task = seed.task ?? "t1";
  const assignment = seed.assignment ?? "as1";
  tx.run(
    "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', 'Починить выгрузку', 'ready', 'runnable', ?, 6, 1, 1, 'seed')",
    [task, assignment],
  );
  tx.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, '{}', 'offered', 3, 1, 1, 'seed')",
    [assignment, task, seed.revision ?? "pr1", seed.node ?? "n1", seed.host === undefined ? "h1" : seed.host],
  );
  tx.run("INSERT INTO criterion (id, task_id, text, mandatory, created_at, updated_at, created_by) VALUES (?, ?, 'Все тесты зелёные', 1, 1, 1, 'seed')", [`cr-${task}`, task]);
  journal(tx, `ev-assign-${assignment}`, "task.assign", [{ type: "task", id: task, rev: 6 }, { type: "assignment", id: assignment, rev: 1 }]);
}

export function journal(tx: Tx, id: string, action: string, entityRefs: readonly { type: string; id: string; rev: number }[]): void {
  appendEvent(tx, {
    id, originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "user", id: "owner" }, action,
    correlationId: `corr-${id}`, entityRefs, result: "ok",
  });
}

export function seedLaunchWorld(tx: Tx): void {
  seedMeta(tx);
  seedWork(tx, "n1");
}

/** Всё, кроме идентичности экземпляра: для базы, которую создал настоящий старт. */
export function seedWork(tx: Tx, node: string): void {
  tx.run("INSERT INTO campaign (id, project_id, title, state, contract_rev_id, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'Выгрузка', 'active', 'contract-1', 1, 1, 'seed')");
  tx.run("INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES ('rq1', 'c1', 'R-1', 'Выгрузка не теряет строк', 'active', 'contract-1', 1, 1, 'seed')");
  tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'bbp1', 'active', 1, 1, 'seed')", [node]);
  journal(tx, "ev-bind-b1", "project.bind", [{ type: "project_binding", id: "b1", rev: 1 }]);
  seedRevision(tx);
  seedAssignedTask(tx, { node });
}
