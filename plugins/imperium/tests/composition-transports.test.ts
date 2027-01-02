// P3C-06, приёмка 06-1: участок транспортов в собранном корне — регистрации, свидетельства, вспомогательные RPC и
// инструменты исполнителя. База настоящая, двойник только у SDK.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { startImperium } from "../src/adapters/bb/imperium-start.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { GuardRequest } from "../src/core/application/execute.ts";
import { sha256Hex } from "../src/core/storage/hash-chain.ts";
import { randomSeed, publicKey, sign } from "../src/ui/owner/crypto.ts";
import { signApproval, type SignedCommand } from "../src/ui/owner/sign-approval.ts";
import { host, KDF, meta, openLayers, owned, seedExecutor, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource, OWN_HOST } from "./support/p3c-repo-facts.ts";
import { fakeSource, HEAD } from "./support/projects-kit.ts";
import type { TransportsHost } from "./support/transports-host.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

const sorted = (list: readonly string[]) => [...list].sort();
const words = (text: string) => text.trim().split(/\s+/);

const RPC_OPERATIONS = words(`campaign.create task.create task.assign task.transition view.filter view.history project.bind project.introduce project.scheme.compose team.limits.set
  launch.settings.set node.admit_local freeze_new launch.unfreeze request_stop criteria.modify check.run attempt.start effects.release review.verify task.accept
  role.create role.resources.set role.save role.copy profile.create profile.edit profile.publish profile.archive profile.validate profile.trial review.reject task.update task.cancel task.archive project.unbind
  pipeline.run.create pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose
  pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete pipeline.run.delete.selected
  pipeline.create pipeline.save pipeline.copy pipeline.archive change.create change.analyze change.decide question.answer`);
const RPC_AUXILIARY = words(`backup.list backup.make backup.restore export.list export.make import.begin import.chunk import.preview import.apply import.list import.read import.delete request.delete.preview request.delete.apply backup.startup backup.retry_startup owner.session.context owner.confirm.read owner.confirm.set view.workspace view.task view.attempt_observation view.journal
  view.diagnostics view.profile_trial projects.list projects.candidates projects.inventory projects.ideas projects.map projects.map.delete projects.map.settings projects.scheme projects.code_graph view.project.passport project.passport.set view.project.rules project.rule.save view.roles view.models view.team view.attention view.board view.create_targets view.assign_options view.agents view.roster_options view.role_resources view.launch_gate view.runs view.run view.live_shot view.forecasts view.changes view.pipelines view.pipeline view.cards view.groups view.card_interactions pipeline.run.answer_interaction`);
/** Имена, под которыми агент видит инструменты; их же называет поручение исполнителю (P3D-10). */
const TOOLS = ["imperium_result_report", "imperium_review_verify", "imperium_task_transition"];
/** Исполнителю без поручения проверки вердикт не выдаётся (К5, T1575). */
const OWN = TOOLS.filter((name) => name !== "imperium_review_verify");

const refusedWith = (code: string, params: Record<string, unknown> = {}) => ({ status: "rejected", error: { code, params } });
const count = (h: TransportsHost, table: "task" | "command_log" | "event") => sql(h).all(`SELECT 1 FROM ${table}`).length;

type Owned = Awaited<ReturnType<typeof owned>>;

const reply = (result: any) => ({ ...JSON.parse(result.content[0].text), isError: result.isError });

describe("регистрации участка транспортов", () => {
  it("на хосте ровно подключённые пары и вспомогательные RPC", async () => {
    const t = await owned();
    expect(t.h.rpcNames()).toEqual(sorted([...RPC_OPERATIONS, ...RPC_AUXILIARY]));
    // Отдельно от пар каталога регистрируются схема, идеи, живая приёмка и классификация изменений.
    expect(t.h.toolNames()).toEqual(["imperium_architecture", "imperium_change_classify", "imperium_idea_add", "imperium_live", ...TOOLS]);
    expect(t.status().transports).toEqual({ rpc: 56, cli: 1, tool: 3 });
    expect(t.status().declared.map((pair) => `${pair.channel} ${pair.operation}`).sort()).toEqual(sorted([
      ...RPC_OPERATIONS.map((name) => `rpc ${name}`), "cli pipeline.run.pause", "tool result.report", "tool review.verify", "tool task.transition",
    ]));
  });

  it("участок транспортов в корне один и стоит последним", () => {
    const sections = imperiumParts.participants.map((participant) => participant.section);
    expect(sections.filter((section) => section === "transports")).toEqual(["transports"]);
    expect(sections.at(-1)).toBe("transports");
    expect(sections.filter((section) => section === "projects")).toEqual(["projects"]);
  });
});

describe("диагностика этого запуска (QA T1514)", () => {
  const read = async (t: Owned) => (await t.h.callRpc("view.diagnostics", { nodeId: meta(t.h, "node_id") })).value;

  it("раздел «Регистрация» — объявленные пары и число по каналам", async () => {
    const t = await owned();
    const { pairs } = await read(t);
    expect(pairs.counts).toEqual({ rpc: 56, cli: 1, tool: 3 });
    expect(pairs.list.map((pair: { channel: string; operation: string }) => `${pair.channel} ${pair.operation}`).sort())
      .toEqual(sorted([...RPC_OPERATIONS.map((name) => `rpc ${name}`), "cli pipeline.run.pause", "tool result.report", "tool review.verify", "tool task.transition"]));
  });

  it("запись среды прошлого запуска — не текущая, этого — текущая", async () => {
    const t = await owned();
    // Первый старт записал host `h1`, этот видит только host источника репозитория.
    await vi.waitFor(async () => expect((await read(t)).environment).toHaveLength(2));
    expect((await read(t)).environment.map(({ hostId, current }: { hostId: string; current: boolean }) => [hostId, current]))
      .toEqual([["h1", false], [OWN_HOST, true]]);
  });
});

describe("окно добавления существующего проекта через зарегистрированный RPC", () => {
  function withInventory(inventory: () => unknown, collected?: (signal: AbortSignal | undefined) => void) {
    const repo = bbOfSource(fakeSource(), "node-fake");
    const client = repo.hosts.experimental_client;
    repo.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
      const transport = client(options);
      return { ...transport, call: (method: string, input: unknown, call: { signal?: AbortSignal }) => {
        if (method === "readProjectInventory") return inventory();
        if (method === "collectRepoFacts") collected?.(call.signal);
        return Reflect.apply(transport.call, transport, [method, input, call]);
      } };
    }) as typeof client;
    return repo;
  }

  it("оценка доступна владельцу без ручной подписи; посторонний плагин её не получает", async () => {
    const scan = vi.fn(() => ({
      ok: true, value: { commit: HEAD, dirty: true, files: [{ path: "README.md", kind: "text", lines: 2, bytes: 40 }] },
    }));
    const t = await owned({}, { repo: withInventory(scan) });
    const input = { bbProjectId: "bb-web", map: true, review: false };
    await expect(t.h.callRpc("projects.inventory", input, { kind: "plugin", pluginId: "foreign" })).rejects.toThrow("transport_not_allowed");
    expect(scan).not.toHaveBeenCalled();
    expect(await t.h.callRpc("projects.inventory", input)).toEqual({ ok: true, value: { ok: true, dirty: true, files: 1, lines: 2, tokens: 10 } });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it.each([
    [Array.from({ length: 51 }, () => "Строка"), "invalid_payload", 50],
    [["я".repeat(16001)], "text_too_large", 16000],
  ] as const)("ошибка пожеланий называет поле и предел", async (wishes, code, max) => {
    const t = await owned();
    const result = await t.signed("project.introduce", {
      scope: { project: "p1" }, payload: { project_id: "p1", wishes, map: false, review: false },
    });
    expect(result).toMatchObject({ status: "rejected", error: { code, params: { field: "wishes", max } } });
  });
});

describe("пары панели доходят до обработчика", () => {
  const BODIES: Readonly<Record<string, (t: Owned) => Parameters<Owned["signed"]>[1]>> = {
    "campaign.create": () => ({
      scope: { project: "p1" }, payload: {
        title: "Пульт", goal: "Первый проход", basis: "Старт среза S1",
        contract: { purpose: "п", scenarios: ["с"], configurations: [], delivery: "д", authority: "Владелец", exclusions: [], acceptance: ["а"] },
        requirement: { code: "R01", text: "т" },
      },
    }),
    "task.create": () => ({ scope: { campaign: "c1" }, payload: { title: "Задача" } }),
    "task.assign": (t) => ({ scope: { task: "t1" }, payload: { profile_revision_id: "rev-1", assignee_node_id: meta(t.h, "node_id") }, expected_rev: 1 }),
    "task.transition": () => ({ scope: { task: "t1" }, payload: { to: "review" }, expected_rev: 1 }),
    "view.filter": () => ({ scope: { project: "p1" } }),
    "view.history": () => ({ scope: { task: "t1" } }),
    "project.introduce": () => ({ scope: { project: "p1" }, payload: { project_id: "p1", wishes: [], map: true, review: false } }),
    "project.scheme.compose": () => ({ scope: { project: "p1" }, payload: {} }),
    "project.bind": (t) => ({ payload: { new_project_name: "web", node_id: meta(t.h, "node_id"), bb_project_id: "bb-web" }, expected_rev: 0 }),
    "team.limits.set": () => ({ payload: { executors: 2, reviewers: 1, expected: { executors: null, reviewers: null } } }),
    "launch.settings.set": () => ({
      payload: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [], expected: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [] } },
    }),
    "node.admit_local": (t) => ({ scope: { node: meta(t.h, "node_id") }, payload: { fingerprint: "b".repeat(64) } }),
    "freeze_new": () => ({ scope: { project: "p1" } }),
    "launch.unfreeze": () => ({ scope: { project: "p1" } }),
    "request_stop": () => ({ scope: { task: "t1" }, payload: { attempt_id: "a1" }, expected_rev: 1 }),
    "criteria.modify": () => ({ scope: { task: "t1" }, payload: { change: "add", text: "т", check: { path: "a.txt", expect: { kind: "exists" } } }, expected_rev: 1 }),
    "review.verify": () => ({ scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: 1 }),
    "task.accept": () => ({ scope: { task: "t1", project: "p1", campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "check.run": () => ({ scope: { task: "t1" }, payload: {}, expected_rev: 1 }),
    "attempt.start": () => ({ scope: { task: "t1" }, payload: {}, expected_rev: 1 }),
    "effects.release": (t) => ({ scope: { node: meta(t.h, "node_id") }, payload: { boot_id: t.status().boot_id, pending_hash: t.status().pending_hash! } }),
    "role.create": () => ({ payload: { name: "Роль", department: "mechanicus", permissions: ["task.view"] } }),
    "role.resources.set": () => ({ payload: { role_id: "нет", skills: [], servers: [], expected: { skills: [], servers: [] } } }),
    "role.save": () => ({ payload: { roleId: "нет", expectedVersion: 1, duties: "", instructions: "Проверь результат", selected: { skills: [], servers: [] } } }),
    "role.copy": () => ({ payload: { roleId: "нет", expectedVersion: 1 } }),
    "profile.create": () => ({ payload: { name: "Агент", role_id: "нет", model: { provider_id: "claude-code", model_id: "m1" }, tools: [] } }),
    "profile.edit": () => ({ payload: { profile_id: "p-нет", tools: [] }, expected_rev: 1 }),
    "profile.publish": () => ({ payload: { profile_id: "p-нет", revision_id: "r-нет" }, expected_rev: 1 }),
    "profile.validate": (t) => ({ payload: {
      roleId: "нет", hostId: OWN_HOST, nodeId: meta(t.h, "node_id"), model: { providerId: "claude-code", modelId: "m1" }, tools: [],
    } }),
    "profile.trial": () => ({ payload: { cancelTrialId: "нет" } }),
    "profile.archive": () => ({ payload: { profile_id: "p-нет", archived: true }, expected_rev: 1 }),
    "review.reject": () => ({ scope: { task: "t1" }, payload: { comment: "Замечание" }, expected_rev: 1 }),
    "task.update": () => ({ scope: { task: "t1" }, payload: { title: "Название" }, expected_rev: 1 }),
    "task.cancel": () => ({ scope: { task: "t1" }, payload: {}, expected_rev: 1 }),
    "task.archive": () => ({ scope: { task: "t1" }, payload: {}, expected_rev: 1 }),
    "project.unbind": () => ({ scope: { project: "p1" }, payload: { binding_id: "b-нет" }, expected_rev: 1 }),
    "pipeline.run.create": () => ({ scope: { project: "p1" }, payload: { pipeline_id: "нет", title: "Заявка", text: "т", start: false } }),
    "pipeline.run.start": () => ({ scope: { campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "pipeline.run.pause": () => ({ scope: { campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "pipeline.run.resume": () => ({ scope: { campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "pipeline.run.stop": () => ({ scope: { campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "pipeline.run.choose": () => ({ scope: { campaign: "c1" }, payload: { choice: "decline", note: "Причина", shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, expected_rev: 1 }),
    "pipeline.run.accept": () => ({ scope: { campaign: "c1" }, payload: { merge: false }, expected_rev: 1 }),
    "pipeline.run.return": () => ({ scope: { campaign: "c1" }, payload: { stage_key: "s", note: "т" }, expected_rev: 1 }),
    "pipeline.run.repeat": () => ({ scope: { campaign: "c1" }, payload: { stage_key: "s" }, expected_rev: 1 }),
    "pipeline.run.update": () => ({ scope: { campaign: "c1" }, payload: { title: "т" }, expected_rev: 1 }),
    "question.answer": () => ({ scope: { campaign: "c1" }, expected_rev: 1,
      payload: { question_id: "q", shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", selections: ["team"] } }),
    "change.decide": () => ({ scope: { campaign: "c1" }, expected_rev: 1,
      payload: { id: "change", previewHash: "a".repeat(64), optionId: "reject" } }),
    "change.create": () => ({ scope: { campaign: "c1" }, payload: { text: "Изменить вид списка" } }),
    "change.analyze": () => ({ scope: { campaign: "c1" }, payload: { id: "chg-1" } }),
    "pipeline.run.delete": () => ({ scope: { campaign: "c1" }, payload: {}, expected_rev: 1 }),
    "pipeline.run.delete.selected": () => ({ scope: {}, payload: { items: [{ campaign: "review-idea", rev: 1 }] } }),
    "pipeline.create": () => ({ payload: { name: "Конвейер", stages: [{ key: "s", title: "Стадия", kind: "owner" }], limits: { cards: 1, run_hours: 1 } } }),
    "pipeline.save": () => ({ payload: { pipeline_id: "нет", base_version: 1, name: "Конвейер", stages: [{ key: "s", title: "Стадия", kind: "owner" }], limits: { cards: 1, run_hours: 1 } } }),
    "pipeline.copy": () => ({ payload: { pipeline_id: "нет", name: "Копия" } }),
    "pipeline.archive": () => ({ payload: { pipeline_id: "нет" } }),
  };

  it("тело задано для каждой подключённой пары", () => expect(sorted(Object.keys(BODIES))).toEqual(sorted(RPC_OPERATIONS)));

  it.each(RPC_OPERATIONS)("%s: ответ даёт обработчик, а не отсутствие операции", async (name) => {
    const t = await owned();
    seedExecutor(t);
    const result = await t.signed(name, BODIES[name]!(t));
    expect(result.error?.code).not.toBe("unknown_operation");
    expect(result.error?.params?.reason).not.toBe("bad_signature");
    expect(["ok", "accepted_pending", "rejected"]).toContain(result.status);
  });

  it("project.bind идёт через обёртку с источником фактов: якорь — коммит из снимка; мимо обёртки — repo_facts_unavailable", async () => {
    const t = await owned();
    const body = BODIES["project.bind"]!(t)!;
    expect(await t.signed("project.bind", body)).toMatchObject({ status: "ok" });
    expect(t.source.requests).toHaveLength(1);
    expect(sql(t.h).all("SELECT base_commit, repo_identity_hash FROM project_binding"))
      .toEqual([{ base_commit: HEAD, repo_identity_hash: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    const direct = t.command("project.bind", { payload: { new_project_name: "api", node_id: meta(t.h, "node_id"), bb_project_id: "bb-api" }, expected_rev: 0 });
    expect(t.run(direct)).toMatchObject(refusedWith("repo_facts_unavailable"));
  });

  it.each(["task.create", "owner.session.context", "owner.confirm.set", "view.workspace"])(
    "%s от другого плагина не принимается: это не панель", async (name) => {
      const t = await owned();
      const before = [count(t.h, "command_log"), count(t.h, "event")];
      await expect(t.h.callRpc(name, {}, { kind: "plugin", pluginId: "other" })).rejects.toThrow("transport_not_allowed");
      expect([count(t.h, "command_log"), count(t.h, "event")]).toEqual(before);
    });

  it.each(["result.report", "task.pause", "task.resume", "campaign.pause", "revoke_authority"])("%s через RPC не зарегистрирована", async (name) => {
    const t = await owned();
    await expect(t.h.callRpc(name, {})).rejects.toThrow("unknown rpc method");
  });
});

describe("свидетельство панели — не из тела запроса", () => {
  const create = { scope: { campaign: "c1" }, payload: { title: "Задача" } };
  const actors = (h: TransportsHost) => sql(h).all<{ actor_json: string }>("SELECT actor_json FROM event WHERE action = 'task.create'")
    .map((row) => JSON.parse(row.actor_json) as { kind: string; assurance: string });

  it("команда панели — владелец уровня A2", async () => {
    const t = await owned();
    expect(await t.signed("task.create", create)).toMatchObject({ status: "ok" });
    expect(actors(t.h)).toMatchObject([{ kind: "user", assurance: "A2" }]);
  });

  it.each(["verifiedOwner", "threadId", "provider", "assurance", "actor", "basis"])("поле %s в теле субъекта не меняет", async (field) => {
    const t = await owned();
    const plain = await t.h.callRpc("task.create", t.command("task.create", create));
    const forged = await t.h.callRpc("task.create", { ...t.command("task.create", create), [field]: "A1claimed" });
    expect(forged.status).toBe(plain.status);
    expect(forged.error).toEqual(plain.error);
    expect(actors(t.h)).toHaveLength(2);
    for (const actor of actors(t.h)) expect(actor).toMatchObject({ kind: "user", id: "owner", assurance: "A2" });
  });

  it("owner_proof внутри payload — invalid_input, задач нет", async () => {
    const t = await owned();
    const result = await t.h.callRpc("task.create", t.command("task.create", { scope: create.scope, payload: { title: "З", owner_proof: {} } }));
    expect(result).toMatchObject(refusedWith("invalid_input", { field: "payload" }));
    expect(count(t.h, "task")).toBe(0);
  });
});

describe("ожидаемая ревизия на входе панели", () => {
  it("task.assign без ревизии — invalid_payload с полем expected_rev до execute", async () => {
    const t = await owned();
    seedExecutor(t);
    const before = count(t.h, "event");
    const result = await t.signed("task.assign", { scope: { task: "t1" }, payload: { profile_revision_id: "rev-1", assignee_node_id: "n" } });
    expect(result).toMatchObject(refusedWith("invalid_payload", { field: "expected_rev" }));
    expect([count(t.h, "event"), count(t.h, "command_log")]).toEqual([before, 0]);
  });
});

describe("лишняя ревизия там, где она запрещена (D805)", () => {
  const BODIES: Readonly<Record<string, (t: Owned) => Parameters<Owned["signed"]>[1]>> = {
    "task.create": () => ({ scope: { campaign: "c1" }, payload: { title: "Задача" } }),
    "team.limits.set": () => ({ payload: { executors: 2, reviewers: 1, expected: { executors: null, reviewers: null } } }),
    "launch.settings.set": () => ({
      payload: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [], expected: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [] } },
    }),
    "node.admit_local": (t) => ({ scope: { node: meta(t.h, "node_id") }, payload: { fingerprint: "b".repeat(64) } }),
    "freeze_new": () => ({ scope: { project: "p1" } }),
    "launch.unfreeze": () => ({ scope: { project: "p1" } }),
  };

  it.each(Object.keys(BODIES))("%s с expected_rev — отказ без событий и задач", async (name) => {
    const t = await owned();
    const before = [count(t.h, "event"), count(t.h, "task")];
    const result = await t.signed(name, { ...BODIES[name]!(t), expected_rev: 0 });
    expect(result.status).toBe("rejected");
    expect(result.error.code).not.toBe("unknown_operation");
    expect([count(t.h, "event"), count(t.h, "task")]).toEqual(before);
  });
});

describe("подтверждение подписью: переключателя «Операции владельца» нет", () => {
  it("операции открыты, сохранённое прежней версией значение их не закрывает", async () => {
    const t = await owned();
    await t.h.storageHost.settings.experimental_set({ owner_operations: false as never });
    expect(await t.h.callRpc("view.diagnostics", { nodeId: meta(t.h, "node_id") })).toMatchObject({ ok: true, value: { ownerProofEnabled: true } });
  });
});

describe("подпись фразой через транспорт", () => {
  it("ответ owner.session.context — только открытые значения", async () => {
    const t = await owned();
    const answer = await t.h.callRpc("owner.session.context", {});
    expect(sorted(Object.keys(answer.value))).toEqual(["cluster_id", "credential_id", "fingerprint", "kdf_params", "node_id", "now"]);
    expect(answer.level).toBe("advisory");
    expect(sorted(Object.keys(answer.value.kdf_params))).toEqual(["N", "p", "r", "salt"]);
  });

  it("без ключа context отвечает unconfigured и называет режим", async () => {
    const h = host();
    await start(h);
    expect(await h.callRpc("owner.session.context", {})).toEqual({ ok: false, code: "unconfigured", level: "advisory", confirm: "none" });
  });
});

describe("чтения главного окна и диалога привязки", () => {
  it("рабочая область, задача, журнал и диагностика отдают данные разрешённого проекта", async () => {
    const t = await owned();
    seedExecutor(t);
    expect(await t.h.callRpc("view.workspace", { projectId: "p1" })).toMatchObject({ ok: true, value: { project: { id: "p1" } } });
    expect(await t.h.callRpc("view.task", { taskId: "t1" })).toMatchObject({ ok: true, value: { task: { id: "t1" } } });
    expect(await t.h.callRpc("view.attempt_observation", { taskId: "t1", attemptId: "a1" })).toEqual({ ok: true, value: null });
    expect(await t.h.callRpc("view.task", { taskId: "t1", attemptId: "a1" })).toEqual({ ok: false, code: "invalid_input" });
    expect(await t.h.callRpc("view.journal", { projectId: "p1" })).toMatchObject({ ok: true });
    expect(await t.h.callRpc("view.diagnostics", { nodeId: meta(t.h, "node_id") })).toMatchObject({ ok: true, value: { ownerProofEnabled: true, owner: {} } });
    expect(await t.h.callRpc("view.workspace", { projectId: "нет" })).toEqual({ ok: false, code: "not_found" });
    expect(await t.h.callRpc("view.task", { taskId: "нет" })).toEqual({ ok: false, code: "not_found" });
    expect(await t.h.callRpc("view.workspace", { projectId: "p1", extra: 1 })).toEqual({ ok: false, code: "invalid_input" });
  });

  // D1092: пока узел не допущен, строки `cluster_node` нет и доска своего узла не называет.
  it("view.diagnostics без nodeId — свой узел, и пока узел не допущен", async () => {
    const t = await owned();
    await vi.waitFor(() => expect(sql(t.h).all("SELECT 1 FROM cluster_node")).toHaveLength(1));
    sql(t.h).run("DELETE FROM cluster_node");
    expect(sql(t.h).all("SELECT 1 FROM cluster_node")).toEqual([]);
    expect((await t.h.callRpc("view.board", {})).value.localNode).toBeNull();
    expect(await t.h.callRpc("view.diagnostics", {})).toMatchObject({ ok: true, value: { node: { nodeId: meta(t.h, "node_id"), admitted: false } } });
  });

  // D1186: по этим названиям «Доска» говорит, что продолжится.
  it("view.diagnostics: задачи удержанных запусков", async () => {
    // Пуск остался от прошлого раза и уже брался в выдачу (срок далеко — первый запуск его не трогает): он удержан.
    const t = await owned({ reconcile: {
      attempts: async (storage) => void storage.uow.run((tx) => void tx.run("INSERT OR IGNORE INTO outbox (id, kind, target_node_id, effect_class, payload_json, dedupe_key, correlation_id, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('o1', 'spawn', 'n', 'mutating', '{}', 'k1', 'co-1', 'pending', 1, 9000000000000, 1, 1, 'seed')")),
      artifacts: async () => undefined,
    } });
    seedExecutor(t);
    sql(t.h).run("INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, created_at, updated_at, created_by) VALUES ('d1', 'c', 'as1', 'a1', 1, 4, 1, 'co-1', 'h', 'controller', 'intent', 1, 1, 'seed')");
    const { value } = await t.h.callRpc("view.diagnostics", {});
    expect(value.hold).toMatchObject({ heldIds: ["o1"], tasks: [{ taskId: "t1", title: "З" }] });
  });

  it("view.diagnostics: запуск, удержанное и узел этого запуска", async () => {
    // Опасный остаток прошлого запуска: с ним удержание само не снимается (D1181).
    const t = await owned({ reconcile: {
      attempts: async (storage) => void storage.uow.run((tx) => void tx.run("INSERT OR IGNORE INTO outbox (id, kind, target_node_id, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('o1', 'spawn', 'n', 'mutating', '{}', 'k1', 'pending', 1, 9000000000000, 1, 1, 'seed')")),
      artifacts: async () => undefined,
    } });
    const { value } = await t.h.callRpc("view.diagnostics", { nodeId: meta(t.h, "node_id") });
    expect(value.start).toEqual({
      outcome: "ready", step: null, reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: t.status().boot_id,
    });
    expect(value.hold).toEqual({ held: true, pending: 1, unknown: 0, heldIds: ["o1"], heldHash: sha256Hex('["o1"]'), heldCount: 1, unreadable: [], stopRequests: 0, tasks: [] });
    // T1531 (D1061): вспомогательные вызовы «Регистрации» и идущая проверка среды.
    expect(sorted(value.pairs.auxiliary)).toEqual(sorted(RPC_AUXILIARY));
    expect(typeof value.environmentPending).toBe("boolean");
    expect(value.node).toMatchObject({ nodeId: meta(t.h, "node_id"), identity: expect.any(String) });
  });

  it("view.diagnostics: пока проверка среды этого запуска идёт, это сказано", async () => {
    const t = await owned({}, { areas: { hosts: { list: () => new Promise<never>(() => undefined) } } });
    expect((await t.h.callRpc("view.diagnostics", { nodeId: meta(t.h, "node_id") })).value.environmentPending).toBe(true);
  });

  it("при отказе обычной сверки диагностика доступна, а экран сбоя копирования не нужен", async () => {
    const first = await owned();
    await unloadAll();
    const h = host(first.h.storageHost);
    const imperium = await startImperium(h.bb, {
      ...imperiumParts, loadSnapshot: openLayers, reconcile: { attempts: async () => { throw new Error("сбой"); }, artifacts: async () => undefined },
    });
    expect(imperium.status()).toMatchObject({ outcome: "failed", step: "reconcile", reason: "step_exception" });
    expect(await h.callRpc("view.diagnostics", {})).toMatchObject({
      ok: true, value: { start: { outcome: "failed", step: "reconcile", reason: "step_exception", reconciled: false } },
    });
    expect(await h.callRpc("backup.startup", {})).toEqual({ ok: true, value: null });
  });

  it.each([
    ["campaign.view", "view.workspace", { projectId: "p1" }],
    ["task.view", "view.workspace", { projectId: "p1" }],
    ["task.view", "view.task", { taskId: "t1" }],
    ["history.view", "view.task", { taskId: "t1" }],
    ["task.view", "view.attempt_observation", { taskId: "t1", attemptId: "a1" }],
    ["history.view", "view.attempt_observation", { taskId: "t1", attemptId: "a1" }],
    ["journal.view", "view.journal", { projectId: "p1" }],
    ["journal.view", "view.journal", { projectId: "p1", taskId: "t1" }],
    ["history.view", "view.journal", { projectId: "p1", taskId: "t1" }],
    ["node.view", "view.diagnostics", { nodeId: "n" }],
    ["node.view", "view.roles", {}],
    ["node.view", "view.models", {}],
    ["node.view", "view.team", {}],
    ["node.view", "view.agents", {}],
    ["node.view", "view.roster_options", {}],
    ["node.view", "view.role_resources", { roleId: "есть" }],
    ["task.view", "view.attention", { projectId: "p1" }],
    ["history.view", "view.attention", { projectId: "p1" }],
    ["task.view", "view.assign_options", { taskId: "t1" }],
    ["task.view", "view.launch_gate", { taskId: "t1" }],
  ])("отказ в %s: %s отвечает «не найдено»", async (action, method, input) => {
    const loadSnapshot = (request: GuardRequest) => (request.action === action ? undefined : openLayers(request));
    const t = await owned({ loadSnapshot });
    seedExecutor(t);
    expect(await t.h.callRpc(method, input)).toEqual({ ok: false, code: "not_found" });
  });

  // D1053: чужая задача определяется по её проекту, как у `view.task`.
  it.each([["p1", true], ["p2", false]])("task.view только в проекте %s: допуск пуска задачи p1 виден — %s", async (project, seen) => {
    const loadSnapshot = (request: GuardRequest) => (request.action === "task.view" && request.scope.project !== project ? undefined : openLayers(request));
    const t = await owned({ loadSnapshot });
    seedExecutor(t);
    expect((await t.h.callRpc("view.launch_gate", { taskId: "t1" })).ok).toBe(seen);
  });

  it("отказ в task.view: доска и цели создания не называют ни задач, ни проектов", async () => {
    const t = await owned({ loadSnapshot: (request: GuardRequest) => (request.action === "task.view" ? undefined : openLayers(request)) });
    seedExecutor(t);
    expect(await t.h.callRpc("view.board", {})).toMatchObject({ ok: true, value: { tasks: [], projects: [], localNode: null } });
    expect(await t.h.callRpc("view.create_targets", {})).toMatchObject({ ok: true, value: { targets: [] } });
  });

  it("список проектов — только разрешённые; отказ в campaign.view даёт пустой список", async () => {
    const t = await owned();
    expect(await t.h.callRpc("projects.list", {})).toMatchObject({ ok: true, value: [{ id: "p1", bindings: [] }] });
    // У плагина один запущенный экземпляр: прежний выгружается.
    await unloadAll();
    const denied = await owned({ loadSnapshot: (request: GuardRequest) => (request.action === "campaign.view" ? undefined : openLayers(request)) });
    expect(await denied.h.callRpc("projects.list", {})).toEqual({ ok: true, value: [] });
  });

  const PATH = "/srv/секретный-каталог";
  const repo = () => {
    const base = bbOfSource(fakeSource(), "n");
    const project = { id: "bb-web", name: "web", sources: [{ id: "s", type: "local_path", hostId: OWN_HOST, path: PATH, isDefault: true }] };
    return { ...base, sdk: { ...base.sdk, projects: { ...base.sdk.projects, list: async () => [project] as never } } };
  };

  it("скрывает пустой отвязанный проект, которого больше нет в BB", async () => {
    const t = await owned({}, { repo: repo() });
    const port = sql(t.h);
    port.run(`INSERT INTO project (id, name, created_at, updated_at, created_by)
      VALUES ('orphan','Исчезнувший',1,1,'seed'), ('rebind','Обычный',1,1,'seed')`);
    for (const [id, bbId] of [["orphan", "bb-missing"], ["rebind", "bb-web"]]) {
      port.run(`INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by)
        VALUES (?,?,?,?,?,1,1,'seed')`, ["b-" + id, id!, meta(t.h, "node_id"), bbId!, id === "orphan" ? "active" : "unbound"]);
    }
    const projects = () => t.h.callRpc("projects.list", {});
    expect(await projects()).toMatchObject({ ok: true, value: [{ id: "p1" }, { id: "orphan" }, { id: "rebind" }] });
    expect(await t.signed("project.unbind", {
      scope: { project: "orphan" }, payload: { binding_id: "b-orphan" }, expected_rev: 1,
    })).toMatchObject({ status: "ok" });
    expect(await projects()).toMatchObject({ ok: true, value: [{ id: "p1" }, { id: "rebind" }] });
    port.run(`INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by)
      VALUES ('history','orphan','Заявка','completed',1,1,'seed')`);
    expect(await projects()).toMatchObject({ ok: true, value: [{ id: "p1" }, { id: "orphan" }, { id: "rebind" }] });
  });

  it("выдаёт путь только у разрешённых одноимённых привязок с одним местным источником", async () => {
    const base = repo();
    const list = vi.fn(async () => [
      { id: "bb1", name: "Два", sources: [{ id: "a", type: "local_path", hostId: OWN_HOST, path: "/one/app" }] },
      { id: "bb2", name: "Два", sources: [{ id: "b", type: "local_path", hostId: OWN_HOST, path: "/two/app" }] },
      { id: "bb3", name: "Два", sources: [
        { id: "c", type: "local_path", hostId: OWN_HOST, path: "/three/app" },
        { id: "d", type: "local_path", hostId: OWN_HOST, path: "/three/tools" },
      ] },
      { id: "bb4", name: "Особый", sources: [{ id: "e", type: "local_path", hostId: OWN_HOST, path: "/four/app" }] },
    ]);
    const t = await owned({}, { repo: { ...base, sdk: { ...base.sdk, projects: { ...base.sdk.projects, list: list as never } } } });
    const port = sql(t.h);
    const node = meta(t.h, "node_id");
    port.run("UPDATE project SET name = 'Два' WHERE id = 'p1'");
    for (const [id, name, bbId] of [["p1", "Два", "bb1"], ["p2", "Два", "bb2"], ["p3", "Два", "bb3"], ["p4", "Особый", "bb4"]]) {
      if (id !== "p1") port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [id, name]);
      port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'active', 1, 1, 'seed')",
        ["b-" + id, id, node, bbId]);
    }
    const result = await t.h.callRpc("projects.list", {}) as { ok: boolean; value: { id: string; bindings: { path?: string }[] }[] };
    expect(result.ok).toBe(true);
    expect(result.value.map(({ id, bindings }) => [id, bindings[0]?.path])).toEqual([
      ["p1", "/one/app"], ["p2", "/two/app"], ["p3", undefined], ["p4", undefined],
    ]);
    port.run(`INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by)
      VALUES ('history','p2','Заявка','completed',1,1,'seed')`);
    port.run("UPDATE project_binding SET state = 'unbound' WHERE id = 'b-p2'");
    port.run("UPDATE project_binding SET ref_state = 'unavailable' WHERE id = 'b-p3'");
    list.mockClear();
    const single = await t.h.callRpc("projects.list", {});
    expect(JSON.stringify(single)).not.toContain("/one/app");
    expect(list).not.toHaveBeenCalled();
  });

  it("projects.candidates: идентификатор и имя, путей и адресов нет", async () => {
    const t = await owned({}, { repo: repo() });
    const answer = await t.h.callRpc("projects.candidates", {});
    expect(answer).toEqual({ ok: true, value: [{ id: "bb-web", name: "web" }] });
    expect(JSON.stringify(answer)).not.toContain(PATH);
  });

  it("projects.candidates: источник не читается — отказ, а не пустой перечень", async () => {
    const base = repo();
    const failing = { ...base, sdk: { ...base.sdk, projects: { ...base.sdk.projects, list: async () => { throw new Error(PATH); } } } };
    const t = await owned({}, { repo: failing });
    expect(await t.h.callRpc("projects.candidates", {})).toEqual({ ok: false, code: "storage_unavailable" });
  });
});

describe("инструменты исполнителя", () => {
  const report = { scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: 1 };
  const review = { scope: { task: "t1" }, payload: { to: "review" }, expected_rev: 1 };
  const attest = (h: TransportsHost, list: string) => sql(h).run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [list],
  );

  it("с загрузчиком самого корня прав нет: отказ, записей нет", async () => {
    const t = await owned({ loadSnapshot: imperiumParts.loadSnapshot });
    const threadId = seedExecutor(t);
    expect(reply(await t.h.callTool("imperium_result_report", report, { threadId })))
      .toMatchObject({ isError: true, ...refusedWith("permission_denied", { layer: "role", reason: "not_granted" }) });
  });

  it("перечень подтверждённых пуст: отчёт проходит, сдача в проверку — claimed_closed_set", async () => {
    const t = await owned();
    const threadId = seedExecutor(t);
    attest(t.h, "[]");
    expect(reply(await t.h.callTool("imperium_task_transition", review, { threadId })))
      .toMatchObject({ isError: true, ...refusedWith("permission_denied", { reason: "claimed_closed_set" }) });
    expect(reply(await t.h.callTool("imperium_result_report", report, { threadId }))).toMatchObject({ isError: false, status: "ok" });
  });

  it("провайдер из перечня — проходят оба; перечень читается из базы на каждом вызове", async () => {
    const t = await owned();
    const threadId = seedExecutor(t);
    attest(t.h, '["claude-code"]');
    expect(reply(await t.h.callTool("imperium_task_transition", review, { threadId }))).toMatchObject({ isError: false, status: "ok" });
  });

  it("назначенный Codex сдаёт работу по наблюдаемому треду, обычный не получает его инструменты", async () => {
    const t = await owned();
    const threadId = seedExecutor(t, "codex");
    attest(t.h, '["codex"]');
    expect(sorted(t.h.configure(threadId, "codex").tools)).toEqual(OWN);
    expect(t.h.configure("th-other", "codex")).toEqual({ tools: [], skills: [] });
    expect(reply(await t.h.callTool("imperium_task_transition", review, { threadId }))).toMatchObject({ isError: false, status: "ok" });
  });

  it("поля threadId и provider из тела инструмента не читаются", async () => {
    const t = await owned();
    const threadId = seedExecutor(t, "acp-x");
    attest(t.h, '["claude-code"]');
    const forged = { ...review, threadId: "th-other", provider: "claude-code" };
    expect(reply(await t.h.callTool("imperium_task_transition", forged, { threadId })))
      .toMatchObject(refusedWith("permission_denied", { reason: "claimed_closed_set" }));
  });

  const unconfirmed = refusedWith("invalid_envelope", { field: "actor.provider" });
  it.each<[string, (read: () => Promise<object>) => Promise<unknown>]>([
    ["ошибка чтения", async () => { throw new Error("host"); }],
    ["провайдер null", async (read) => ({ ...(await read()), providerId: null })],
    ["другой тред", async (read) => ({ ...(await read()), id: "th-other" })],
  ])("провайдер не подтверждён (%s) — отказ до execute", async (_label, getThread) => {
    const t = await owned({}, { getThread });
    const threadId = seedExecutor(t);
    const before = count(t.h, "command_log");
    expect(reply(await t.h.callTool("imperium_result_report", report, { threadId }))).toMatchObject({ isError: true, ...unconfirmed });
    expect(count(t.h, "command_log")).toBe(before);
  });

  it("провайдер проверяющего временно неизвестен — вердикт можно повторить", async () => {
    const t = await owned({}, { getThread: async (read) => ({ ...(await read()), providerId: null }) });
    const threadId = seedExecutor(t);
    const before = count(t.h, "command_log");
    const result = await t.h.callTool("imperium_review_verify", { scope: { task: "t1" }, payload: { result: "fail" }, expected_rev: 1 }, { threadId });
    expect(reply(result)).toMatchObject({ isError: true, status: "rejected",
      error: { code: "acceptance_not_permitted", params: { reason: "snapshot_unavailable" }, retryable: true } });
    expect(count(t.h, "command_log")).toBe(before);
  });

  it("вызов отменён во время чтения провайдера — команда не запускается", async () => {
    const cancel = new AbortController();
    const t = await owned({}, { getThread: async (read) => (cancel.abort(), read()) });
    const threadId = seedExecutor(t);
    const before = [count(t.h, "command_log"), count(t.h, "event")];
    const result = await t.h.callTool("imperium_result_report", report, { threadId, signal: cancel.signal });
    expect(result).toEqual({ content: [{ type: "text", text: "Вызов отменён" }], isError: true });
    expect([count(t.h, "command_log"), count(t.h, "event")]).toEqual(before);
  });

  it("выдача: подтверждённому исполнителю — оба инструмента, claimed — только отчёт, чужому треду и без прав — ни одного", async () => {
    const t = await owned();
    const threadId = seedExecutor(t);
    attest(t.h, "[]");
    expect(t.h.configure(threadId, "claude-code").tools).toEqual(["imperium_result_report"]);
    attest(t.h, '["claude-code"]');
    expect(sorted(t.h.configure(threadId, "claude-code").tools)).toEqual(OWN);
    expect(t.h.configure("th-other", "claude-code")).toEqual({ tools: [], skills: [] });
    await unloadAll();
    const closed = await owned({ loadSnapshot: imperiumParts.loadSnapshot });
    expect(closed.h.configure(seedExecutor(closed), "claude-code").tools).toEqual([]);
  });
});
