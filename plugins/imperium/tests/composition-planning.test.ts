// P5-09: `campaign.create` — команда владельца через `execute` на настоящей базе и через корень. Ожидания — литералы карточки.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "./support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { createTestEvidence, OPEN_LAYERS } from "./support/ops-kit.ts";
import { createTestStorage } from "./support/sqlite-port.ts";
import { startImperium, type ImperiumParts, type OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import type { Application } from "../src/core/application/execute.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { isExposed } from "../src/core/application/transports/exposure.ts";
import { parseRpcCall } from "../src/core/application/transports/rpc-schemas.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { composeApplication } from "../src/composition/application.ts";
import { createSanitizer } from "../src/core/context/sanitizer.ts";
import { composeCampaigns, contractTransitions } from "../src/composition/planning.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { OwnerProof } from "../src/core/application/assurance/owner-proof.ts";
import type { SubjectBoundary } from "../src/core/application/transports/actor-resolution.ts";

const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };

const loadSnapshot = createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p-layers" }) });

const PAYLOAD = {
  title: "Пульт", goal: "Первый проход", basis: "Старт среза S1",
  contract: {
    purpose: "Проверить сквозной путь", scenarios: ["Владелец запускает одну задачу"], configurations: [] as string[],
    delivery: "Файл в выделенном проекте", authority: "Владелец", exclusions: [] as string[], acceptance: ["Задача принята владельцем"],
  },
  requirement: { code: "R01", text: "Файл отчёта создан" },
};

type Binding = { node?: string; state?: string };
const bind = (run: (sql: string, params: (string | number)[]) => unknown, project: string, { node = "n1", state = "active" }: Binding = {}) => {
  run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [project, project]);
  run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, 1, 1, 'seed')",
    [`b-${project}`, project, node, `bb-${project}`, state]);
};

const open: ReturnType<typeof createTestStorage>[] = [];
afterEach(() => { for (const st of open.splice(0)) st.close(); });

function world(options: { transitions?: Parameters<typeof composeCampaigns>[1]; binding?: Binding | null; known?: readonly { ref: string; value: string }[] } = {}) {
  const st = createTestStorage();
  open.push(st);
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  if (options.binding !== null) bind((sql, params) => st.port.run(sql, params), "p1", options.binding ?? {});
  const issuer = createTestEvidence(st);
  let ids = 0;
  const composed = composeApplication({
    uow: createUnitOfWork(st.port, () => null, options.known === undefined ? undefined : createSanitizer(() => options.known!)), originNodeId: "n1", now: () => 10_000,
    newId: () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`, reportPersistFailure: () => undefined,
    loadSnapshot, ownerConfigured: () => true, ownerProofEnabled: true, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof,
  });
  composeCampaigns({ registerOperation: composed.registerOperation, nodeId: "n1" }, options.transitions);
  let n = 0;
  const envelope = (over: { scope?: Record<string, string>; payload?: unknown; expected_rev?: number; command_id?: string } = {}) => ({
    command_id: over.command_id ?? `01930000-0000-7000-9000-${String(++n).padStart(12, "0")}`, name: "campaign.create",
    scope: over.scope ?? { project: "p1" }, payload: over.payload ?? PAYLOAD, issued_at: 1, correlation_id: "corr",
    ...(over.expected_rev === undefined ? {} : { expected_rev: over.expected_rev }),
  });
  const run = (over: Parameters<typeof envelope>[0] = {}, actor: CommandActor = OWNER) => {
    const e = envelope(over);
    return composed.application.execute(e, issuer.evidence(actor, e));
  };
  const all = <T = Record<string, unknown>>(sql: string) => st.port.all<T>(sql);
  const counts = () => ["campaign", "product_contract_revision", "requirement", "decision", "plan_revision", "event"]
    .map((table) => (st.port.get(`SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n);
  return { st, issuer, composed, envelope, run, all, counts };
}

const NOTHING = [0, 0, 0, 0, 0, 0];
const outcomeOf = (result: { status: string; error?: { code: string; params: Record<string, unknown> } | undefined }) =>
  [result.status, result.error?.code, result.error?.params.reason];

describe("campaign.create: сквозной литерал (проверка 1)", () => {
  it("активная кампания с принятым контрактом, одним требованием и решением владельца", () => {
    const w = world();
    const result = w.run();
    expect(result.status).toBe("ok");
    const [campaign] = w.all("SELECT id, project_id, title, goal, state, rev, contract_rev_id, created_by FROM campaign");
    const [revision] = w.all("SELECT id, campaign_id, rev_no, status, purpose, scope_json, exclusions_json, acceptance_json FROM product_contract_revision");
    const [requirement] = w.all("SELECT id, campaign_id, code, text, status FROM requirement");
    expect(campaign).toEqual({ id: campaign!.id, project_id: "p1", title: "Пульт", goal: "Первый проход", state: "active", rev: 4, contract_rev_id: revision!.id, created_by: "owner" });
    expect([revision!.rev_no, revision!.status, revision!.purpose, revision!.exclusions_json, revision!.acceptance_json])
      .toEqual([1, "accepted", "Проверить сквозной путь", "[]", '["Задача принята владельцем"]']);
    const scope = JSON.parse(revision!.scope_json as string) as Record<string, unknown>;
    const { requirements, ...drafted } = scope;
    expect(drafted).toEqual({
      v: 1, scenarios: ["Владелец запускает одну задачу"], configurations: [], delivery: "Файл в выделенном проекте", authority: "Владелец", change_request_id: null,
    });
    expect(requirements).toEqual([{ id: requirement!.id, code: "R01", text: "Файл отчёта создан" }]);
    expect([requirement!.code, requirement!.status, requirement!.campaign_id]).toEqual(["R01", "active", campaign!.id]);
    expect(w.all("SELECT authorized_by, basis, kind FROM decision")).toEqual([{ authorized_by: "user", basis: "Старт среза S1", kind: "contract_accept" }]);
    expect(result.entity_refs).toEqual([
      { type: "campaign", id: campaign!.id, rev: 4 }, { type: "product_contract_revision", id: revision!.id, rev: 1 }, { type: "requirement", id: requirement!.id, rev: 1 },
    ]);
    expect(w.all("SELECT action FROM event ORDER BY rowid").map((row) => row.action))
      .toEqual(["contract.drafted", "requirement.added", "contract.accepted", "campaign.create"]);
    // Событие команды называет только проект: тексты кампании в журнал команды не попадают.
    const [own] = w.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'campaign.create'");
    expect(JSON.parse(own!.payload_json)).toStrictEqual({ project_id: "p1" });
  });

  it("повтор того же command_id — прежний результат, строк +0; иное тело — command_id_reused", () => {
    const w = world();
    const command_id = "01930000-0000-7000-a000-000000000001";
    const first = w.run({ command_id });
    const before = w.counts();
    expect(w.run({ command_id })).toEqual(first);
    expect(outcomeOf(w.run({ command_id, payload: { ...PAYLOAD, title: "Другой" } }))).toEqual(["rejected", "command_id_reused", undefined]);
    expect(w.counts()).toEqual(before);
  });

  it("вторая команда в том же проекте — вторая кампания", () => {
    const w = world();
    expect([w.run().status, w.run().status]).toEqual(["ok", "ok"]);
    expect(w.counts()[0]).toBe(2);
  });
});

describe("campaign.create: очистка названия и цели (D846)", () => {
  const CANARY = "SECRET-CANARY-1";
  it("известное значение в title и goal заменено ссылкой и не попадает ни в строку, ни в событие, ни куда-либо в базу", () => {
    const w = world({ known: [{ ref: "mcp_token", value: CANARY }] });
    expect(w.run({ payload: { ...PAYLOAD, title: `Пульт ${CANARY}`, goal: `Цель: ${CANARY}` } }).status).toBe("ok");
    expect(w.all("SELECT title, goal FROM campaign")).toEqual([{ title: "Пульт credential_ref:mcp_token", goal: "Цель: credential_ref:mcp_token" }]);
    const tables = w.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
    expect(tables.length).toBeGreaterThan(20);
    for (const { name } of tables) expect(JSON.stringify(w.all(`SELECT * FROM ${name}`)), name).not.toContain(CANARY);
  });

  it("без известных значений название и цель записаны как есть", () => {
    const w = world({ known: [] });
    expect(w.run().status).toBe("ok");
    expect(w.all("SELECT title, goal FROM campaign")).toEqual([{ title: "Пульт", goal: "Первый проход" }]);
  });
});

describe("campaign.create: порядок отказов", () => {
  const contract = (over: Record<string, unknown>) => ({ ...PAYLOAD, contract: { ...PAYLOAD.contract, ...over } });
  const { scenarios: _s, delivery: _d, authority: _a, ...old } = PAYLOAD.contract;
  it.each<[string, unknown]>([
    ["лишнее поле state", { ...PAYLOAD, state: "draft" }],
    ["поле автора", { ...PAYLOAD, created_by: "evil" }],
    ["идентификатор кампании", { ...PAYLOAD, id: "c9" }],
    ["проект из тела", { ...PAYLOAD, project_id: "p2" }],
    ["пустой acceptance", contract({ acceptance: [] })],
    ["пустые scenarios", contract({ scenarios: [] })],
    ["пустая строка сценария", contract({ scenarios: [" "] })],
    ["контракт прежней формы", { ...PAYLOAD, contract: { ...old, scope: {} } }],
    ["change_request_id", contract({ change_request_id: "cr1" })],
    ["название из 201 знака", { ...PAYLOAD, title: "я".repeat(201) }],
    ["пустое название", { ...PAYLOAD, title: "  " }],
    ["пустая цель", { ...PAYLOAD, goal: "" }],
    ["пустое основание", { ...PAYLOAD, basis: "" }],
    ["пустой код требования", { ...PAYLOAD, requirement: { code: "", text: "x" } }],
    ["без требования", (({ requirement: _r, ...rest }) => rest)(PAYLOAD)],
  ])("строка 1: %s → invalid_payload, строк 0", (_name, payload) => {
    const w = world();
    expect(outcomeOf(w.run({ payload }))).toEqual(["rejected", "invalid_payload", undefined]);
    expect(w.counts()).toEqual(NOTHING);
  });

  it("название из 200 знаков проходит: знак — не единица UTF-16", () => {
    const w = world();
    expect(w.run({ payload: { ...PAYLOAD, title: "𝄞".repeat(200) } }).status).toBe("ok");
  });

  it("строка 1: задан expected_rev → invalid_payload раньше области", () => {
    const w = world();
    expect(outcomeOf(w.run({ expected_rev: 0, scope: {} }))).toEqual(["rejected", "invalid_payload", undefined]);
    expect(w.counts()).toEqual(NOTHING);
  });

  it.each<[string, Record<string, string>, string]>([
    ["без проекта", {}, "scope_required"],
    ["с задачей", { project: "p1", task: "t1" }, "scope_mismatch"],
    ["с кампанией", { project: "p1", campaign: "c1" }, "scope_mismatch"],
    ["несуществующий проект", { project: "p9" }, "scope_mismatch"],
  ])("строки 2–3: область %s → %s, строк 0", (_name, scope, code) => {
    const w = world();
    expect(outcomeOf(w.run({ scope }))).toEqual(["rejected", code, undefined]);
    expect(w.counts()).toEqual(NOTHING);
  });

  it.each<[string, Binding]>([["привязка только на чужом узле", { node: "n2" }], ["привязка снята", { state: "detached" }]])(
    "строка 4: %s → project_not_bound, строк 0", (_name, binding) => {
      const w = world({ binding });
      expect(outcomeOf(w.run())).toEqual(["rejected", "project_not_bound", undefined]);
      expect(w.counts()).toEqual(NOTHING);
    });

  it.each(["draft", "addRequirement", "accept"] as const)("строка 5: отказ перехода %s — его код, строк кампании и контракта 0", (step) => {
    const w = world({ transitions: { ...contractTransitions, [step]: () => ({ ok: false, code: "history_invalid" }) } });
    expect(outcomeOf(w.run())).toEqual(["rejected", "history_invalid", undefined]);
    expect(w.counts()).toEqual(NOTHING);
  });
});

describe("campaign.create: право и транспорт (проверка 3)", () => {
  it("владелец без доказательства → permission_denied, approval_required, строк 0", () => {
    const w = world();
    expect(outcomeOf(w.run({}, UNSIGNED))).toEqual(["rejected", "permission_denied", "approval_required"]);
    expect(w.counts()).toEqual(NOTHING);
  });

  it.each<[string, CommandActor]>([
    ["агент", { kind: "agent", id: "a1", via: "tool", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-1" } }],
    ["автоматизация", { kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" }],
    ["CLI", { kind: "user", id: "cli-user", via: "cli", assurance: "A0" }],
  ])("%s: отказ права, строк 0", (_name, actor) => {
    const w = world();
    const result = w.run({}, actor);
    expect([result.status, result.error?.code]).toEqual(["rejected", "permission_denied"]);
    expect(w.counts()).toEqual(NOTHING);
  });

  it("операция выдана только панели и принимает тело по своей схеме", () => {
    expect((["rpc", "cli", "tool"] as const).map((channel) => isExposed("campaign.create", channel))).toEqual([true, false, false]);
    const ids = { now: () => 1, newCommandId: () => "01930000-0000-7000-8000-000000000001" };
    const call = (payload: unknown) => parseRpcCall("campaign.create", { command_id: "01930000-0000-7000-8000-000000000002", scope: { project: "p1" }, payload }, ids).ok;
    expect([call(PAYLOAD), call({ ...PAYLOAD, state: "draft" })]).toEqual([true, false]);
  });
});

// ── через корень ───────────────────────────────────────────────────────────────────────────────

afterAll(() => disposeStorageHosts());

function evidenceOf(boundary: SubjectBoundary, proof?: OwnerProof) {
  const issued = boundary.evidence("rpc", proof === undefined ? {} : { proof });
  if (!issued.ok) throw new Error(issued.error.code);
  return issued.evidence;
}

function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    ...transportSurfaces(),
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    sdk: { ...fake.sdk, system: { config: async () => ({ serverId: "s1" }) }, hosts: { list: async () => [] } },
    events: fake.bbEvents,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, storageHost,
    sql: () => createHostSql(storageHost.storage).port,
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
    },
  };
}

const rootParts = (over: Partial<ImperiumParts>): ImperiumParts => ({
  ...imperiumParts, reconcile: { attempts: async () => undefined, artifacts: async () => undefined }, ...over,
});

describe("участок campaigns в корне: права настоящие", () => {
  /** Корень как в сборке: права, граница и перечень участков свои. */
  async function rooted() {
    const first = createHost();
    let boundary: SubjectBoundary | undefined;
    let storage: OperationsContext["storage"] | undefined;
    await startImperium(first.bb, rootParts({ participants: [
      { section: "seed", operations: (ctx) => void (storage = ctx.storage), transports: (ctx) => void (boundary = ctx.boundary) },
    ] }));
    expect(storage).toBeDefined();
    await first.unload();
    const h = createHost(first.storageHost);
    let application: Application | undefined;
    const parts = rootParts({});
    await startImperium(h.bb, {
      ...parts,
      participants: [...parts.participants, { section: "probe", transports: (ctx) => ((application = ctx.application), void (boundary = ctx.boundary)) }],
    });
    const meta = (name: string) => h.sql().all<{ value: string }>("SELECT value FROM meta WHERE key = ?", [name])[0]!.value;
    bind((sql, params) => h.sql().run(sql, params), "p1", { node: meta("node_id") });
    const body = { command_id: "01930000-0000-7000-8000-000000000001", name: "campaign.create", scope: { project: "p1" }, payload: PAYLOAD, issued_at: Date.now(), correlation_id: "c" };
    const run = () => application!.execute(body, evidenceOf(boundary!, undefined));
    const campaigns = () => h.sql().all("SELECT project_id, state FROM campaign");
    return { h, run, campaigns };
  }

  it("команда панели — кампания создана; узел привязки собственный", async () => {
    const w = await rooted();
    expect(outcomeOf(w.run())).toEqual(["ok", undefined, undefined]);
    expect(w.campaigns()).toEqual([{ project_id: "p1", state: "active" }]);
    await w.h.unload();
  });
});
