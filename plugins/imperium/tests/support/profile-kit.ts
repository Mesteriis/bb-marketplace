// P6A-12: строки профилей и ревизий для проверок слоёв права. Ревизии проходят настоящие проверку и публикацию;
// писателя таблиц в `src/` нет до P6A-10, поэтому строки вставляет тест.
import { approvalFor, NODE_CATALOG, profileAt, setIn, validRevisionRaw } from "../../src/core/organization/fixtures.ts";
import { readAuthority } from "../../src/core/organization/published-authority.ts";
import { publishRevision, validateDraft, type AgentProfileRevision } from "../../src/core/organization/revision.ts";
import { createProfileLayers } from "../../src/core/application/profile-layers.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";
import { agent, createOpsKit, type Kit, type KitOptions } from "./ops-kit.ts";

export { readAuthority };

/** Узел, знающий весь словарь действий (у каталога фикстуры их три) и модель провайдера настоящего пуска. */
const CATALOG = { ...NODE_CATALOG, models: [...NODE_CATALOG.models, "claude-code:claude-sonnet-5-5", "claude-code:claude-opus-5-5"], permission_actions: [...PERMISSION_ACTIONS] };

/** `set` — правки тела по пути `a.b.c` до проверки и публикации: хэш считается уже по ним. */
export function publishedRevision(id: string, profileId: string, actions: readonly string[], set: Readonly<Record<string, unknown>> = {}): AgentProfileRevision {
  const raw = validRevisionRaw();
  for (const [path, value] of Object.entries(set)) setIn(raw, path, value);
  raw.id = id;
  raw.profile_id = profileId;
  (raw.authority as { permissions: unknown }).permissions = actions.map((action) => ({ action }));
  const checked = validateDraft(raw, CATALOG);
  if (!checked.ok) throw new Error(`ревизия не прошла проверку: ${checked.error.code}`);
  const published = publishRevision(checked.value, { profile: profileAt(null, profileId), approval: approvalFor(checked.value) });
  if (!published.ok) throw new Error(`ревизия не опубликована: ${published.error.code}`);
  return published.value;
}

export function seedProfile(port: SqlPort, id: string, kind = "specialist"): void {
  port.run(
    "INSERT INTO agent_profile (id, name, slug, department, kind, archived, created_at, updated_at, created_by) VALUES (?, ?, ?, 'mechanicus', ?, 0, 1, 1, 'seed')",
    [id, id, id, kind],
  );
}

export interface RevisionRow {
  readonly state?: string;
  /** Столбец профиля строки; тело остаётся прежним. */
  readonly profileColumn?: string;
  readonly body?: string;
}

let revisionNo = 0;

export function seedRevision(port: SqlPort, revision: AgentProfileRevision, row: RevisionRow = {}): void {
  port.run(
    "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 'seed')",
    [revision.id, row.profileColumn ?? revision.profile_id, ++revisionNo, row.state ?? "published", revision.content_hash, row.body ?? JSON.stringify(revision)],
  );
}

export const layersPort = () => createProfileLayers({ readAuthority });

export interface Seat {
  readonly task: string;
  readonly actions: readonly string[];
  /** Вид профиля ревизии; от него класс инварианта. */
  readonly kind?: string;
  readonly revision?: string;
}

/** Исполнитель `name`: профиль, опубликованная ревизия, назначение с ней и текущая попытка задачи. Задача уже есть. */
export function seat(k: Kit, name: string, at: Seat) {
  const revision = at.revision ?? `rev-${name}`;
  const profile = `prof-${name}`;
  seedProfile(k.st.port, profile, at.kind);
  seedRevision(k.st.port, publishedRevision(revision, profile, at.actions));
  const assignment = `as-${name}`;
  k.st.port.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, ?, 'node-2', '{}', 'active', 1, 1, 'seed')",
    [assignment, at.task, revision],
  );
  k.seedAttempt(at.task, `att-${name}`, "running", { assignment });
  const actor = agent(name);
  k.seat(actor);
  return actor;
}

/** Обвязка операций с настоящим портом слоёв: кампания `c1` проекта `p1`, задачи `t1` и `t2`. */
export function createLayersKit(options: KitOptions = {}): Kit {
  const k = createOpsKit({ layers: layersPort(), ...options });
  k.seedCampaign("c1");
  k.seedTask("t1");
  k.seedTask("t2");
  return k;
}
