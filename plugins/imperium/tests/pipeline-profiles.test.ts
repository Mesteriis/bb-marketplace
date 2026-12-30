// К6 (T1575), стык 12: профили пар «роль, модель» версии заявки публикует команда владельца; при пуске профиль только
// подбирается. На настоящих миграциях, с настоящими функциями ролей и ревизий.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { publishMissingProfiles, readPipelineProfile } from "../src/core/application/ops/pipeline-profiles.ts";
import type { RosterDeps } from "../src/core/application/ops/roster.ts";
import type { PreflightRecord } from "../src/core/application/assurance/environment/mode.ts";
import { recordHostPreflight } from "../src/core/application/assurance/environment/record.ts";
import type { OperationContext } from "../src/core/application/registry.ts";
import { outsideTemplate, roleNameKey } from "../src/core/organization/role.ts";
import { AgentProfileRevisionSchema } from "../src/core/organization/revision.ts";
import { appraiseDraft, matchesSource } from "../src/core/organization/s1-publication.ts";
import { buildS1Revision, s1Rights } from "../src/core/organization/s1-revision.ts";
import type { ModelCatalog } from "../src/core/ports/roster.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { insertRole } from "../src/core/storage/profiles.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";

const SONNET = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const HAIKU = { provider_id: "claude-code", model_id: "claude-haiku-5-5" };
const CATALOG: ModelCatalog = {
  models: [{ providerId: "claude-code", modelId: "claude-sonnet-5-6" }, { providerId: "claude-code", modelId: "claude-haiku-5-5" }], unreadable: [],
};

let st: TestStorage;
let uow: UnitOfWork;
let ids: number;
const newId = (): string => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;

function preflight(hostId: string): void {
  const record: PreflightRecord = {
    hostId, env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable",
    unavailable_on_host: false, reasons: [], facts: {} as never, factsKey: "",
  };
  expect(recordHostPreflight({ uow, nodeId: "n1", bootId: "boot", clock: { now: () => 100 }, newId }, {
    preflight: record, collected: { unverified: [], permissions: [], unanswered: [] }, hostProbe: "disabled",
  })).toMatchObject({ ok: true });
}

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  ids = 0;
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key!, value!]);
  }
  expect(uow.run((tx) => insertRole(tx, {
    id: "role-dev", name: "Разработчик", nameKey: "разработчик", department: "mechanicus",
    permissions: ["task.view", "workspace.write", "result.report", "task.update", "review.request"],
  }, { at: 1, by: "seed" })).ok).toBe(true);
});
afterEach(() => st.close());

const deps = (catalog: ModelCatalog | undefined): RosterDeps => ({
  organization: { outside: outsideTemplate, nameKey: roleNameKey, rights: s1Rights, assemble: buildS1Revision, matches: matchesSource, appraise: appraiseDraft },
  templates: DEPARTMENT_TEMPLATES, bootId: "boot", catalog: () => catalog,
});

/** Контекст команды владельца «Отдать в работу», внутри её единицы работы. */
function publish(pairs: Parameters<typeof publishMissingProfiles>[2], options: { catalog?: ModelCatalog | undefined; hostId?: string } = {}) {
  const done = uow.run((tx) => {
    const actor = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;
    const ctx: OperationContext = {
      tx, actor, now: 5_000, attemptId: undefined, newId, checkRev: () => { throw new Error("ревизию заявки функция не сверяет"); },
      envelope: { command_id: "01930000-0000-7000-8000-0000000000ff", name: "pipeline.run.start", scope: { campaign: "c1" }, actor, payload: {}, expected_rev: 7, issued_at: 5_000, correlation_id: "c" },
    };
    return publishMissingProfiles(ctx, deps("catalog" in options ? options.catalog : CATALOG), pairs, options.hostId);
  });
  if (!done.ok) throw new Error(done.error.reason);
  return done.value;
}
const rows = () => st.port.all<{ role: string; model: string; state: string; published: number }>(
  "SELECT s.role_id AS role, s.model_id AS model, r.state AS state, (p.current_published_rev = r.id) AS published " +
  "FROM agent_profile p JOIN agent_profile_revision r ON r.profile_id = p.id JOIN agent_profile_revision_source s ON s.revision_id = r.id ORDER BY s.model_id",
);

describe("профили версии заявки", () => {
  const PAIRS = [{ role: "role-dev", model: SONNET }, { role: "role-dev", model: HAIKU }, { role: "role-dev", model: SONNET }];

  it("нет профиля — создаётся и публикуется по одному на пару; тело годится пуску", () => {
    preflight("h1");
    expect(publish(PAIRS)).toBeNull();
    expect(rows().map((row) => ({ ...row }))).toEqual([
      { role: "role-dev", model: "claude-haiku-5-5", state: "published", published: 1 },
      { role: "role-dev", model: "claude-sonnet-5-6", state: "published", published: 1 },
    ]);
    const found = readPipelineProfile(st.port, PAIRS[0]!, "h1")!;
    const body = st.port.get<{ body_json: string }>("SELECT body_json FROM agent_profile_revision WHERE id = ?", [found])!.body_json;
    const revision = AgentProfileRevisionSchema.parse(JSON.parse(body));
    expect(revision.model).toMatchObject(SONNET);
    expect(revision.execution.hosts).toEqual(["h1"]);
  });

  it("повтор второго профиля не создаёт", () => {
    preflight("h1");
    publish(PAIRS);
    expect(publish(PAIRS)).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it("готовый подбирается по роли, модели и машине; другой машины — нет", () => {
    preflight("h1");
    publish([PAIRS[0]!]);
    expect(readPipelineProfile(st.port, PAIRS[0]!, "h1")).toBeDefined();
    expect(readPipelineProfile(st.port, PAIRS[0]!, "h2")).toBeUndefined();
    expect(readPipelineProfile(st.port, PAIRS[1]!, "h1")).toBeUndefined();
    expect(readPipelineProfile(st.port, { role: "role-other", model: SONNET }, "h1")).toBeUndefined();
  });

  it("модели нет в каталоге — названа пара, ничего не создано", () => {
    preflight("h1");
    const unknown = { role: "role-dev", model: { provider_id: "claude-code", model_id: "claude-none" } };
    expect(publish([PAIRS[0]!, unknown])).toEqual(unknown);
    expect(rows()).toEqual([]);
  });

  it("машина не определена (ни одной либо две) — названа пара; названная явно годится", () => {
    expect(publish(PAIRS)).toEqual(PAIRS[0]);
    preflight("h1");
    preflight("h2");
    expect(publish(PAIRS)).toEqual(PAIRS[0]);
    expect(publish([PAIRS[0]!], { hostId: "h2" })).toBeNull();
    expect(readPipelineProfile(st.port, PAIRS[0]!, "h2")).toBeDefined();
  });

  it("каталог не прочитан — временный отказ, ничего не создано", () => {
    preflight("h1");
    expect(() => publish(PAIRS, { catalog: undefined })).toThrow();
    expect(rows()).toEqual([]);
  });

  it("роли нет — названа пара", () => {
    preflight("h1");
    const gone = { role: "role-gone", model: SONNET };
    expect(publish([gone])).toEqual(gone);
  });
});
