// P3B-09: операции `project.bind` и `project.unbind` через настоящие `execute`, проверку права и границу субъекта; факты
// репозитория подаёт подставной источник через серверную обёртку. Номера в названиях — проверки карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  anchored, createProjectsKit, facts, HEAD, NEXT_HEAD, NODE, OTHER_ROOT, ROOT, type Command, type ProjectsKit,
} from "../../../../tests/support/projects-kit.ts";
import { dump, type Env } from "../../../../tests/support/assurance-kit.ts";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createOpsKit } from "../../../../tests/support/ops-kit.ts";
import { createOperationRegistry } from "../registry.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { registerCatalogOperations } from "../ops/register.ts";
import { readRevision } from "../view/revision.ts";
import type { CommandActor, CommandEnvelope } from "../envelope.ts";
import { failed, type Result } from "../result.ts";
import type { OperationError } from "../errors.ts";
import { createProjectOperations } from "./project-ops.ts";
import { createRepoFactsSlot, projectIntent, storedAddress } from "./repo-facts.ts";

// Отпечаток репозитория с одним корнем `1` × 40 (проверка (3)).
const IDENTITY = "81c77a46869b0d48c3b4b433588549185b2e51a8e8b69bf3288c7ffb208ae3f5";

let k: ProjectsKit;
beforeEach(() => void (k = createProjectsKit()));
afterEach(() => k.close());

const rows = () => [k.count("project"), k.count("project_binding")];
const events = () => k.count("event");
const code = (result: Result) => [result.status, result.error?.code];
const newProject = (name: unknown = "web", bbProjectId = "bb-web"): Command =>
  ({ payload: { new_project_name: name, node_id: NODE, bb_project_id: bbProjectId }, expected_rev: 0 });
const existing = (project: string, bbProjectId: string, rev = k.revOf("project", project)): Command =>
  ({ scope: { project }, payload: { project_id: project, node_id: NODE, bb_project_id: bbProjectId }, expected_rev: rev });
const unbinding = (project: string, binding: string, rev = k.revOf("project_binding", binding)): Command =>
  ({ name: "project.unbind", scope: { project }, payload: { binding_id: binding }, expected_rev: rev });
const binding = (id: string) => k.row("SELECT * FROM project_binding WHERE id = ?", [id]);

describe("первая привязка (4), (16), (18)", () => {
  it("создаёт проект и привязку, одно событие, ревизия растёт", async () => {
    const before = readRevision(k.base.st.port).rev;
    const { project, binding: id, result } = await k.bindNew("web");
    expect(result.status).toBe("ok");
    expect(rows()).toEqual([1, 1]);
    expect(k.row("SELECT name, rev FROM project WHERE id = ?", [project])).toEqual({ name: "web", rev: 1 });
    expect(binding(id)).toMatchObject({
      project_id: project, node_id: NODE, bb_project_id: "bb-web", source_ref: "https://git.example/org/web",
      base_commit: HEAD, repo_identity_hash: IDENTITY, state: "active", ref_state: "ok", rev: 1,
    });
    expect(result.entity_refs).toEqual([{ type: "project", id: project, rev: 1 }, { type: "project_binding", id, rev: 1 }]);
    expect(events()).toBe(1);
    const event = k.row<{ action: string; entity_refs_json: string }>("SELECT action, entity_refs_json FROM event");
    expect(event.action).toBe("project.bind");
    expect(JSON.parse(event.entity_refs_json)).toEqual(result.entity_refs);
    expect(readRevision(k.base.st.port).rev).toBeGreaterThan(before);
  });

  it("повтор той же команды — сохранённый ответ без новых строк, событий и вызова источника", async () => {
    const command = { ...newProject(), command_id: "01930000-0000-7000-b000-0000000000aa" };
    const first = await k.call(command);
    const calls = k.source.requests.length;
    expect(await k.call(command)).toEqual(first);
    expect([rows(), events(), k.source.requests.length]).toEqual([[1, 1], 1, calls]);
  });
});

describe("(2): не владелец", () => {
  const denied = (result: Result) => {
    expect(code(result)).toEqual(["rejected", "permission_denied"]);
    expect([rows(), events()]).toEqual([[0, 0], 0]);
  };

  it("агент A1 attested своей попытки", async () => {
    k.base.seedCampaign("c1");
    k.base.seedTask("x");
    k.base.seedAttempt("x", "att-1", "running");
    k.base.subjects.bindThread("att-1", "th-1");
    k.base.subjects.permanent("att-1", "worker");
    denied(await k.call({ ...newProject(), evidence: k.base.subjects.tool("th-1") }));
    expect(k.source.requests).toHaveLength(0);
  });

  it("автоматизация", async () => denied(await k.call({ ...newProject(), evidence: k.base.subjects.automation("scheduler") })));

  it("панель без доказательства", async () => denied(await k.call({ ...newProject(), evidence: k.base.subjects.rpc() })));

  it("панель с доказательством другой команды", async () => {
    const other = k.prepare({ ...newProject(), command_id: "01930000-0000-7000-b000-0000000000bb" }).envelope;
    const foreign = k.base.subjects.rpc(k.base.subjects.proof(other as never));
    const result = await k.call({ ...newProject(), command_id: "01930000-0000-7000-b000-0000000000cc", evidence: foreign });
    expect(code(result)).toEqual(["rejected", "permission_denied"]);
    // Неверная подпись учитывается своим событием защиты (P3B-03); событий команды и строк проекта нет.
    expect([rows(), k.rows("SELECT action FROM event")]).toEqual([[0, 0], [{ action: "approval.failed" }]]);
  });

  it("CLI", async () => {
    denied(await k.call({ ...newProject(), evidence: k.base.subjects.cli() }));
    expect(k.source.requests).toHaveLength(0);
  });

  it("без фактов команды обработчик сам требует доказательство, вид и уровень субъекта ему не довод", () => {
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createProjectOperations({ nodeId: NODE, snapshots: createRepoFactsSlot() }));
    // Обработчик напрямую, без фактов: через `execute` субъект без доказательства A2 не получает.
    const actor: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
    for (const name of ["project.bind", "project.unbind"]) {
      const envelope = { ...(k.prepare({ ...newProject(), name }).envelope as unknown as CommandEnvelope), actor };
      let result: Result | undefined;
      k.base.uow.run((tx) => {
        try {
          registry.get(name)!.handler({ tx, envelope, actor, now: 1, attemptId: undefined, checkRev: () => undefined, newId: () => "id-1" });
        } catch (error) {
          result = failed("rejected", (error as OperationError).body);
        }
      });
      expect(result && code(result), name).toEqual(["rejected", "permission_denied"]);
    }
    expect([rows(), events()]).toEqual([[0, 0], 0]);
  });
});

describe("(5), (21): факты из тела не читаются, снимок только свой", () => {
  it.each(["repo_identity_hash", "source_ref", "base_commit", "replaces"])("поле %s в теле — invalid_payload", async (field) => {
    const command = newProject();
    const result = await k.call({ ...command, payload: { ...(command.payload as object), [field]: "x" } });
    expect(code(result)).toEqual(["rejected", "invalid_payload"]);
    expect([rows(), events(), k.source.requests.length]).toEqual([[0, 0], 0, 0]);
  });

  it("команда без снимка — repo_facts_unavailable, за command_id не записана", () => {
    const result = k.execute(newProject());
    expect(code(result)).toEqual(["rejected", "repo_facts_unavailable"]);
    expect(result.error?.retryable).toBe(true);
    expect([rows(), events(), k.count("command_log")]).toEqual([[0, 0], 0, 0]);
  });

  it("снимок с иным намерением не подходит", () => {
    const { envelope, evidence } = k.prepare(newProject());
    const other = { ...envelope, payload: { new_project_name: "other", node_id: NODE, bb_project_id: "bb-web" } };
    k.slot.put({ intent: projectIntent(other as never), facts: facts() });
    expect(code(k.app.execute(envelope, evidence))).toEqual(["rejected", "repo_facts_unavailable"]);
    expect(rows()).toEqual([0, 0]);
  });

  it("один снимок дважды не используется; после снятия ячейки его нет", () => {
    k.slot.put({ intent: "i", facts: facts() });
    expect(k.slot.take("other")).toBeUndefined();
    expect(k.slot.take("i")).toEqual(facts());
    expect(k.slot.take("i")).toBeUndefined();
    k.slot.put({ intent: "i", facts: facts() });
    k.slot.clear();
    expect(k.slot.take("i")).toBeUndefined();
  });

  it.each([["узел", { nodeId: "node-2" }], ["проект BB", { bbProjectId: "bb-other" }]] as const)(
    "%s в снимке не тот, что в теле, — repo_facts_stale, временный", async (_name, over) => {
      const command = { ...newProject(), command_id: "01930000-0000-7000-b000-0000000000dd" };
      const result = await k.call(command, over);
      expect([...code(result), result.error?.retryable]).toEqual(["rejected", "repo_facts_stale", true]);
      expect([rows(), events(), k.count("command_log")]).toEqual([[0, 0], 0, 0]);
      expect((await k.call(command)).status).toBe("ok");
    });

  const MARK = "leak" + "marker";
  const loud = { message: `fatal: ${MARK}`, sourceRef: `https://bob:${MARK}@git.example/x` };

  it.each([
    "project_unreadable", "source_missing", "source_ambiguous", "source_foreign_host", "source_path_invalid", "source_changed",
    "repo_layout_not_allowed", "repo_config_not_allowed", "git_failed", "git_timeout", "git_output_too_large", "host_no_answer",
    "repo_changed_during_read", "commit_id_malformed", "repo_config_changed", "repo_config_rollback_failed",
  ] as const)("причина источника %s названа в params.reason, прочее из ответа не попадает", async (reason) => {
    k.source.answer = () => ({ refused: reason, ...loud });
    const result = await k.call(newProject());
    expect([...code(result), result.error?.retryable]).toEqual(["rejected", "repo_facts_unavailable", true]);
    expect(result.error).toEqual({ code: "repo_facts_unavailable", i18n_key: "error.repo_facts_unavailable", params: { reason }, retryable: true });
    expect([rows(), events(), k.count("command_log")]).toEqual([[0, 0], 0, 0]);
  });

  it("запрещённая настройка называется только из закрытого перечня и только у отказа настроек, значение не выводится", async () => {
    k.source.answer = () => ({ refused: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config", value: `!${MARK}` });
    expect((await k.call(newProject())).error?.params).toEqual({
      reason: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config",
    });
    k.source.answer = () => ({ refused: "repo_config_not_allowed", setting: MARK as "include.path" });
    expect((await k.call(newProject())).error?.params).toEqual({ reason: "repo_config_not_allowed" });
    k.source.answer = () => ({ refused: "git_failed", setting: "include.path" });
    expect((await k.call(newProject())).error?.params).toEqual({ reason: "git_failed" });
  });

  it.each([
    ["причина вне перечня", () => ({ refused: `fatal: ${MARK}` as "git_failed" })],
    ["причина не строка", () => ({ refused: { [MARK]: 1 } as unknown as "git_failed" })],
    ["исключение с текстом git", () => Promise.reject(new Error(`fatal: ${MARK} ${loud.sourceRef}`))],
  ])("%s: отказ без причины, текста источника нет ни в ответе, ни в базе", async (_name, answer) => {
    k.source.answer = answer;
    const result = await k.call(newProject());
    expect([result.error?.code, result.error?.params]).toEqual(["repo_facts_unavailable", {}]);
    expect(JSON.stringify(result) + dump({ st: k.base.st } as Env)).not.toContain(MARK);
  });

  it("отказ источника не прячет отказ, решаемый без фактов", async () => {
    await k.bindNew("web");
    k.source.answer = () => ({ refused: "git_failed" });
    expect(code(await k.call(newProject("two")))).toEqual(["rejected", "binding_exists"]);
  });

  it("источник отказал — repo_facts_unavailable", async () => {
    k.source.answer = () => Promise.reject(new Error("отказ источника"));
    expect(code(await k.call(newProject()))).toEqual(["rejected", "repo_facts_unavailable"]);
    k.source.answer = () => undefined;
    expect(code(await k.call(newProject()))).toEqual(["rejected", "repo_facts_unavailable"]);
    expect([rows(), k.count("command_log")]).toEqual([[0, 0], 0]);
  });
});

describe("(6)–(8), (20): сверка с якорем", () => {
  const second = async (over: Parameters<typeof k.bindMore>[2]) => {
    const first = await k.bindNew("web");
    const before = events();
    const out = await k.bindMore(first.project, "bb-two", over);
    return { first, out, added: events() - before };
  };
  const refused = async (over: Parameters<typeof k.bindMore>[2], expected: string) => {
    const { out, added } = await second(over);
    expect(code(out.result)).toEqual(["rejected", expected]);
    expect([rows(), added]).toEqual([[1, 1], 0]);
  };

  it("опорный коммит — предок, а отпечаток от его корней другой — repo_mismatch", () =>
    refused({ anchor: { commit: HEAD, present: true, ancestor: true, roots: [OTHER_ROOT] } }, "repo_mismatch"));

  it("опорного коммита нет и корни текущего другие — repo_mismatch", () =>
    refused({ anchor: { commit: HEAD, present: false, ancestor: false, roots: [] }, roots: [OTHER_ROOT] }, "repo_mismatch"));

  it("опорного коммита нет, корни текущего совпадают — base_commit_unavailable", () =>
    refused({ anchor: { commit: HEAD, present: false, ancestor: false, roots: [] } }, "base_commit_unavailable"));

  it("копия отстала: опорный коммит есть, но не предок — base_commit_unavailable", () =>
    refused({ anchor: { commit: HEAD, present: true, ancestor: false, roots: [ROOT] } }, "base_commit_unavailable"));

  it("признак «предок» без самого коммита не принимается", () =>
    refused({ anchor: { commit: HEAD, present: false, ancestor: true, roots: [ROOT] } }, "base_commit_unavailable"));

  it("чужая история без слияния (T1254): коммит есть, корни от него свои, но он не предок — repo_mismatch", () =>
    refused({ anchor: { commit: HEAD, present: true, ancestor: false, roots: [ROOT] }, roots: [OTHER_ROOT] }, "repo_mismatch"));

  it("контроль: тот же снимок с признаком «предок» принят", async () => {
    const { out } = await second({ anchor: { commit: HEAD, present: true, ancestor: true, roots: [ROOT] }, roots: [OTHER_ROOT] });
    expect(out.result.status).toBe("ok");
    expect(rows()).toEqual([1, 2]);
  });

  it("вливание чужой истории не мешает: корней от текущего коммита больше", async () => {
    const { out } = await second({ roots: [ROOT, OTHER_ROOT] });
    expect(out.result.status).toBe("ok");
    expect(binding(out.binding)).toMatchObject({ base_commit: HEAD, repo_identity_hash: IDENTITY });
  });

  it("опорный коммит снимка не тот, что у якоря в базе, — repo_facts_stale", () =>
    refused({ anchor: { commit: NEXT_HEAD, present: true, ancestor: true, roots: [ROOT] } }, "repo_facts_stale"));

  it("снимок без сведений о якоре — repo_facts_stale", () => refused({ anchor: undefined }, "repo_facts_stale"));
});

describe("(9), (12): снятие и повторная привязка", () => {
  it("снятие переводит в unbound, строки остаются, событие одно; повтор — binding_not_active", async () => {
    const { project, binding: id } = await k.bindNew("web");
    const [before, seen] = [rows(), events()];
    const result = k.unbind(project, id);
    expect(result.status).toBe("ok");
    expect(result.entity_refs).toEqual([{ type: "project", id: project, rev: 1 }, { type: "project_binding", id, rev: 2 }]);
    expect(result.new_rev).toBe(2);
    expect(binding(id)).toMatchObject({ state: "unbound", rev: 2 });
    expect([rows(), events() - seen]).toEqual([before, 1]);
    const again = k.unbind(project, id);
    expect(code(again)).toEqual(["rejected", "binding_not_active"]);
    expect(events() - seen).toBe(1);
  });

  it("якорь переживает снятие: другой репозиторий не принимается, тот же — та же строка с прежней парой", async () => {
    const { project, binding: id } = await k.bindNew("web");
    k.unbind(project, id);
    const foreign = { anchor: { commit: HEAD, present: false, ancestor: false, roots: [] }, roots: [OTHER_ROOT] };
    expect(code((await k.bindMore(project, "bb-two", foreign)).result)).toEqual(["rejected", "repo_mismatch"]);
    const replaced = await k.call(
      { scope: { project }, payload: { project_id: project, node_id: NODE, bb_project_id: "bb-web" }, expected_rev: k.revOf("project_binding", id) },
      anchored(foreign),
    );
    expect(code(replaced)).toEqual(["rejected", "repo_mismatch"]);
    const again = await k.call(
      { scope: { project }, payload: { project_id: project, node_id: NODE, bb_project_id: "bb-web" }, expected_rev: k.revOf("project_binding", id) },
      anchored(),
    );
    expect(again.status).toBe("ok");
    expect(again.new_rev).toBe(3);
    expect(binding(id)).toMatchObject({ state: "active", base_commit: HEAD, repo_identity_hash: IDENTITY, rev: 3 });
    expect([rows(), k.revOf("project", project)]).toEqual([[1, 1], 1]);
  });
});

describe("(10): чужой проект, область, версии", () => {
  it("проекта нет — project_not_found", async () => {
    const result = await k.call(existing("p-none", "bb-web", 1));
    expect(code(result)).toEqual(["rejected", "project_not_found"]);
  });

  it("область другого проекта, без проекта или с лишним измерением — scope_mismatch без раскрытия", async () => {
    const { project } = await k.bindNew("web");
    const seen = events();
    const base = existing(project, "bb-two");
    for (const scope of [{ project: "p-other" }, {}, { project, task: "x" }, { project, campaign: "c1" }, { project, node: NODE }]) {
      const result = await k.call({ ...base, scope }, anchored({ bbProjectId: "bb-two" }));
      expect(result.error, JSON.stringify(scope)).toEqual({ code: "scope_mismatch", i18n_key: "error.scope_mismatch", params: {}, retryable: false });
    }
    expect(code(await k.call({ ...newProject("n", "bb-three"), scope: { project } }))).toEqual(["rejected", "scope_mismatch"]);
    expect([rows(), events()]).toEqual([[1, 1], seen]);
  });

  it("неверный expected_rev — rev_conflict с названной сущностью: проект или привязка", async () => {
    const { project, binding: id } = await k.bindNew("web");
    const [seen, stored] = [events(), k.count("command_log")];
    const conflict = (result: Result, entity: string, expected: number, actual: number) => {
      expect(code(result)).toEqual(["conflict", "rev_conflict"]);
      expect(result.error?.params).toEqual({ entity, expected, actual });
    };
    conflict((await k.bindMore(project, "bb-two", {}, 7)).result, "project", 7, 1);
    conflict(await k.call({ ...newProject("n", "bb-three"), expected_rev: 1 }), "project", 1, 0);
    conflict(k.execute(unbinding(project, id, 7)), "project_binding", 7, 1);
    expect([rows(), events(), k.count("command_log")]).toEqual([[1, 1], seen, stored]);
    k.unbind(project, id);
    // Повторная привязка пары сверяется с ревизией привязки, а не проекта.
    conflict((await k.bindMore(project, "bb-web", {}, 1)).result, "project_binding", 1, 2);
  });

  it("без expected_rev — invalid_payload с названным полем, до чтения проекта", async () => {
    for (const command of [newProject(), existing("p-none", "bb-web", 0), unbinding("p-none", "b-none", 0)]) {
      const result = k.execute({ ...command, expected_rev: undefined, scope: command.scope });
      expect(result.error).toMatchObject({ code: "invalid_payload", params: { field: "expected_rev" } });
    }
    expect(rows()).toEqual([0, 0]);
  });

  it.each([
    ["оба", { project_id: "p1", new_project_name: "web" }],
    ["ни одного", {}],
  ])("%s из project_id и new_project_name — invalid_payload", async (_name, over) => {
    const result = await k.call({ payload: { ...over, node_id: NODE, bb_project_id: "bb-web" }, expected_rev: 0 });
    expect(code(result)).toEqual(["rejected", "invalid_payload"]);
    expect(rows()).toEqual([0, 0]);
  });

  it("снятие с лишним измерением области — scope_mismatch, строка не тронута", async () => {
    const { project, binding: id } = await k.bindNew("web");
    const before = [binding(id), events()];
    for (const extra of [{ task: "x" }, { campaign: "c1" }, { node: NODE }]) {
      const result = k.execute({ ...unbinding(project, id), scope: { project, ...extra } });
      expect(code(result), JSON.stringify(extra)).toEqual(["rejected", "scope_mismatch"]);
    }
    expect([binding(id), events()]).toEqual(before);
  });

  it("снятие привязки чужого проекта и несуществующей — один и тот же scope_mismatch", async () => {
    const mine = await k.bindNew("mine");
    const theirs = await k.bindNew("theirs", {}, "bb-two");
    k.unbind(theirs.project, theirs.binding);
    const [before, seen] = [binding(theirs.binding), events()];
    const foreign = k.execute(unbinding(mine.project, theirs.binding));
    const missing = k.execute(unbinding(mine.project, "b-none", 1));
    const stale = k.execute(unbinding(mine.project, theirs.binding, 9));
    for (const result of [foreign, missing, stale]) {
      expect(result.error).toEqual({ code: "scope_mismatch", i18n_key: "error.scope_mismatch", params: {}, retryable: false });
    }
    expect([binding(theirs.binding), events()]).toEqual([before, seen]);
  });
});

describe("(11): узел", () => {
  const node = (admission: string) => k.base.st.port.run(
    "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, created_at, updated_at, created_by) VALUES (?, 'cluster-1', 'controller', 'fp', ?, 1, 1, 'seed')",
    [NODE, admission],
  );

  it("чужой узел — node_not_bindable", async () => {
    const result = await k.call({ payload: { new_project_name: "web", node_id: "node-2", bb_project_id: "bb-web" }, expected_rev: 0 }, { nodeId: "node-2" });
    expect(code(result)).toEqual(["rejected", "node_not_bindable"]);
    expect([rows(), events()]).toEqual([[0, 0], 0]);
  });

  it.each(["pending", "draining", "revoked", "quarantined"])("свой узел в состоянии %s — node_not_bindable", async (admission) => {
    node(admission);
    expect(code(await k.call(newProject()))).toEqual(["rejected", "node_not_bindable"]);
    expect([rows(), events()]).toEqual([[0, 0], 0]);
  });

  it("свой допущенный узел принимается", async () => {
    node("admitted");
    expect((await k.call(newProject())).status).toBe("ok");
  });
});

describe("(13): занятая пара", () => {
  it("активная в другом проекте — binding_exists, снятая в другом — binding_bound_elsewhere", async () => {
    const one = await k.bindNew("one");
    const two = await k.bindNew("two", {}, "bb-two");
    const taken = async () => [
      await k.bindMore(two.project, "bb-web"), { result: await k.call(newProject("three")) },
    ].map(({ result }) => code(result));
    expect(await taken()).toEqual([["rejected", "binding_exists"], ["rejected", "binding_exists"]]);
    expect(code((await k.bindMore(one.project, "bb-web")).result)).toEqual(["rejected", "binding_exists"]);
    k.unbind(one.project, one.binding);
    const seen = events();
    expect(await taken()).toEqual([["rejected", "binding_bound_elsewhere"], ["rejected", "binding_bound_elsewhere"]]);
    expect([rows(), events()]).toEqual([[2, 2], seen]);
  });
});

describe("(14), (15), (17): идентичность, адрес, имя", () => {
  it.each([["история неполна", { incomplete: true }], ["коммитов нет", { headCommit: undefined, roots: [] }]] as const)(
    "%s — repo_identity_unavailable", async (_name, over) => {
      expect(code(await k.call(newProject(), over))).toEqual(["rejected", "repo_identity_unavailable"]);
      expect([rows(), events()]).toEqual([[0, 0], 0]);
    });

  it("неполная история у следующей привязки — тот же отказ", async () => {
    const { project } = await k.bindNew("web");
    expect(code((await k.bindMore(project, "bb-two", { incomplete: true })).result)).toEqual(["rejected", "repo_identity_unavailable"]);
  });

  const SECRET = "s3cr" + "etpart";
  it.each([
    [`https://bob:${SECRET}@git.example/org/web`, "https://git.example/org/web"],
    [`https://${SECRET}@git.example/org/web?token=${SECRET}#${SECRET}`, "https://git.example/org/web"],
    [`ssh://git:${SECRET}@git.example:22/org/web`, "ssh://git.example:22/org/web"],
    [`https://bob:p@${SECRET}@git.example/org/web`, "https://git.example/org/web"],
    [`git@git.example:org/web`, "git.example:org/web"],
    ["/srv/repos/web", "/srv/repos/web"],
  ])("адрес %j хранится без учётных данных", async (sourceRef, stored) => {
    const { binding: id } = await k.bindNew("web", { sourceRef });
    expect(binding(id).source_ref).toBe(stored);
    expect(dump({ st: k.base.st } as Env)).not.toContain(SECRET);
  });

  it("удалённого адреса нет (P3C-09) — в строке NULL, привязка принята", async () => {
    const { binding: id, result } = await k.bindNew("web", { sourceRef: null });
    expect(result.status).toBe("ok");
    expect(binding(id).source_ref).toBeNull();
  });

  it.each([["пустое", ""], ["из пробелов", "   "], ["201 знак", "я".repeat(201)]])("имя %s — project_name_invalid", async (_name, name) => {
    expect(code(await k.call(newProject(name)))).toEqual(["rejected", "project_name_invalid"]);
    expect([rows(), events()]).toEqual([[0, 0], 0]);
  });

  it("имя из 200 знаков принимается; знак вне BMP считается одним", async () => {
    expect((await k.call(newProject("я".repeat(200)))).status).toBe("ok");
    expect((await k.call(newProject("\u{1F600}".repeat(200), "bb-two"))).status).toBe("ok");
  });
});

// T1413-r1: адрес разбирается по закрытому перечню форм; что не разобрано однозначно — отказ без записи.
describe("(15) r1: адрес репозитория — только разобранные формы", () => {
  const S = "mark" + "er7q";

  it.each([
    ["https://h.example/org@team/w", "https://h.example/org@team/w"],
    ["https://h.example/o?u=a@b", "https://h.example/o"],
    [`https://${S}@h.example/o#${S}`, "https://h.example/o"],
    [`https://u:p@${S}@h.example/o`, "https://h.example/o"],
    ["ssh://git@h.example:2222/o.git", "ssh://h.example:2222/o.git"],
    ["https://[2001:db8::1]:8443/o", "https://[2001:db8::1]:8443/o"],
    ["https://h.example", "https://h.example"],
    [`git@h.example:org/web.git`, "h.example:org/web.git"],
    ["h.example:/srv/web", "h.example:/srv/web"],
    ["/srv/My Repo", "/srv/My Repo"],
  ])("%j хранится как %j", async (sourceRef, stored) => {
    const { binding: id, result } = await k.bindNew("web", { sourceRef });
    expect(result.status).toBe("ok");
    expect(binding(id).source_ref).toBe(stored);
  });

  it.each([
    ["пробел впереди", ` https://u:${S}@h.example/o`],
    ["табуляция впереди", `\thttps://u:${S}@h.example/o`],
    ["пробел внутри", `https://h.example/o ${S}`],
    ["без схемы с двумя косыми", `//u:${S}@h.example/o`],
    ["внешний транспорт", `ext::https://u:${S}@h.example/o`],
    ["одна косая после схемы", `https:/u:${S}@h.example/o`],
    ["без схемы и @ с параметрами", `h.example/o/w?token=${S}`],
    ["кодированные учётные данные без @", `https://u%3A${S}%40h.example/o`],
    ["незакодированная косая в пароле", `https://u:pa/${S}@h.example/o`],
    ["косая после цифр пароля", `https://u:1234/${S}@h.example/o`],
    ["scp с параметрами", `git@h.example:o?token=${S}`],
    ["scp с @ в пути", `h.example:o@${S}`],
    ["http", `http://u:${S}@h.example/o`],
    ["git", `git://h.example/${S}`],
    ["file", `file:///srv/${S}`],
    ["две косые без @", `//h.example/${S}`],
    ["локальный путь с @", `/u:${S}@h.example/o`],
    ["локальный путь с параметрами", `/srv/o?token=${S}`],
    ["локальный путь с пробелом в конце", `/srv/${S} `],
    ["относительный путь", `../${S}`],
    ["пустая строка", ""],
    ["перевод строки", `https://h.example/o\n${S}`],
    ["невидимый знак", `https://h.example/o\u200b${S}`],
    ["не строка", 42 as unknown as string],
  ])("%s — отказ без записи, маркера в базе нет", async (_name, sourceRef) => {
    const result = await k.call(newProject(), { sourceRef });
    expect(result.error).toEqual({
      code: "repo_facts_unavailable", i18n_key: "error.repo_facts_unavailable", params: { reason: "repo_config_not_allowed" }, retryable: true,
    });
    expect([rows(), events(), k.count("command_log")]).toEqual([[0, 0], 0, 0]);
    expect(dump({ st: k.base.st } as Env)).not.toContain(S);
  });

  it.each([
    ["локальный путь с @ в конце", (n: number) => `/${"a ".repeat(n / 2)}@`], ["узел без двоеточия", (n: number) => "a".repeat(n)],
    ["много @ в адресе", (n: number) => `https://${"@".repeat(n)}h/o`], ["scp с запретным знаком в конце", (n: number) => `h:${"a/".repeat(n / 2)}?`],
  ])("разбор за линейное время: %s", { timeout: HANG_MS }, (_name, build) => {
    expectLinearGrowth((size) => {
      const value = build(size);
      return () => void storedAddress(value);
    });
  });

  it("в событие, ответ и command_log адрес не попадает", async () => {
    const { result } = await k.bindNew("web", { sourceRef: `https://h.example/${S}` });
    const stored = ["SELECT * FROM event", "SELECT * FROM command_log"].map((sql) => JSON.stringify(k.rows(sql))).join();
    expect(JSON.stringify(result) + stored).not.toContain(S);
  });
});

// D800: пока в проекте есть незавершённая попытка, привязку не снять.
describe("(12) r1: снятие при незавершённой попытке проекта — project_busy", () => {
  const busy = async (state: string, projectOfTask?: string) => {
    const { project, binding: id } = await k.bindNew("web");
    k.base.seedCampaign("c9", { project_id: projectOfTask ?? project });
    k.base.seedTask("t9", { campaign_id: "c9", project_id: projectOfTask ?? project });
    k.base.seedAttempt("t9", "a9", state);
    const before = [binding(id), events(), k.revOf("project", project)];
    return { project, id, result: k.unbind(project, id), before };
  };

  it.each(["none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"])(
    "состояние %s — отказ, записей 0", async (state) => {
      const { project, id, result, before } = await busy(state);
      expect(result.error).toEqual({ code: "project_busy", i18n_key: "error.project_busy", params: {}, retryable: false });
      expect([binding(id), events(), k.revOf("project", project)]).toEqual(before);
    });

  it.each(["stopped", "finished", "failed_agent", "failed_infra", "superseded"])("состояние %s — снятие принято", async (state) => {
    expect((await busy(state)).result.status).toBe("ok");
  });

  it("попытка другого проекта не мешает", async () => {
    expect((await busy("running", "p-other")).result.status).toBe("ok");
  });

  it("неверная ревизия и чужая привязка отвечают раньше занятости", async () => {
    const { project, id } = await busy("running");
    expect(code(k.execute(unbinding(project, id, 7)))).toEqual(["conflict", "rev_conflict"]);
    expect(code(k.execute(unbinding("p-other", id)))).toEqual(["rejected", "scope_mismatch"]);
  });
});

describe("r1: факты источника проверяются по виду, а не на истинность", () => {
  it.each([
    ["нет признака неполной истории", { incomplete: undefined as unknown as boolean }],
    ["признак неполной истории строкой", { incomplete: "false" as unknown as boolean }],
  ])("%s — repo_identity_unavailable", async (_name, over) => {
    expect(code(await k.call(newProject(), over))).toEqual(["rejected", "repo_identity_unavailable"]);
    expect(rows()).toEqual([0, 0]);
  });

  it.each([["ancestor", "false"], ["present", "true"], ["ancestor", 1]])("%s = %j не считается подтверждением", async (field, value) => {
    const { project } = await k.bindNew("web");
    const anchor = { commit: HEAD, present: true, ancestor: true, roots: [ROOT], [field]: value };
    expect(code((await k.bindMore(project, "bb-two", { anchor })).result)).toEqual(["rejected", "base_commit_unavailable"]);
  });

  it("повтор корня и регистр коммитов не меняют ни отпечаток, ни якорь", async () => {
    const lower = "a".repeat(40);
    const { project, binding: id } = await k.bindNew("web", { headCommit: lower.toUpperCase(), roots: [ROOT, ROOT] });
    expect(binding(id)).toMatchObject({ base_commit: lower, repo_identity_hash: IDENTITY });
    const out = await k.bindMore(project, "bb-two", { anchor: { commit: lower.toUpperCase(), present: true, ancestor: true, roots: [ROOT, ROOT] } });
    expect(out.result.status).toBe("ok");
  });
});

describe("(27): якорь — единственная пара всех строк проекта", () => {
  const seed = (project: string, pair: readonly [string | null, string | null][]) => {
    k.base.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES (?, 'seed', 1, 1, 'seed')", [project]);
    pair.forEach(([hash, commit], i) => k.base.st.port.run(
      `INSERT INTO project_binding (id, project_id, node_id, bb_project_id, repo_identity_hash, base_commit, state, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'unbound', 1, 1, 'seed')`,
      [`${project}-${i}`, project, NODE, `${project}-bb-${i}`, hash, commit],
    ));
  };

  it.each([
    ["разные отпечатки", [[IDENTITY, HEAD], ["f".repeat(64), HEAD]]],
    ["разные опорные коммиты", [[IDENTITY, HEAD], [IDENTITY, NEXT_HEAD]]],
    ["пустой base_commit", [[IDENTITY, null]]],
    ["пустой отпечаток", [[null, HEAD]]],
    ["пустые строки", [["", ""]]],
    ["годная пара и строка без неё", [[IDENTITY, HEAD], [null, null]]],
    ["строк нет", []],
  ] as const)("%s — project_anchor_invalid", async (_name, pairs) => {
    seed("p9", pairs as never);
    const before = rows();
    const result = await k.call(existing("p9", "bb-new", 1), anchored({ bbProjectId: "bb-new" }));
    expect(code(result)).toEqual(["rejected", "project_anchor_invalid"]);
    expect([rows(), events()]).toEqual([before, 0]);
  });

  it("вторая привязка повторяет пару первой, а не заводит свою", async () => {
    const { project } = await k.bindNew("web");
    await k.bindMore(project, "bb-two", { headCommit: NEXT_HEAD, sourceRef: "https://mirror.example/web" });
    const pairs = k.rows("SELECT DISTINCT repo_identity_hash, base_commit FROM project_binding WHERE project_id = ?", [project]);
    expect(pairs).toEqual([{ repo_identity_hash: IDENTITY, base_commit: HEAD }]);
    expect([rows(), k.revOf("project", project)]).toEqual([[1, 2], 2]);
  });
});

// D755: сущность названа только у операций проекта; ответ остальных на расхождение ревизии прежний побайтно.
describe("прежние операции: расхождение ревизии без названной сущности", () => {
  it("ответ дословно прежний, в command_log ничего не записано", () => {
    const kit = createOpsKit();
    kit.seedCampaign("c1");
    kit.seedTask("x");
    const result = kit.execute("task.update", { scope: { task: "x" }, payload: { title: "другая" }, expected_rev: 9 });
    expect(JSON.stringify(result)).toBe(
      '{"status":"conflict","entity_refs":[],"event_id":null,"error":{"code":"rev_conflict","i18n_key":"error.rev_conflict","params":{"expected":9,"actual":1},"retryable":true}}',
    );
    expect(kit.rows("SELECT command_id FROM command_log")).toEqual([]);
    kit.close();
  });
});

describe("намерение команды", () => {
  const base = { command_id: "c", name: "project.bind", scope: { project: "p" }, payload: { a: 1, b: 2 }, expected_rev: 1 };
  it.each([
    ["тот же конверт", base, true],
    ["другой порядок полей тела", { ...base, payload: { b: 2, a: 1 } }, true],
    ["другой command_id", { ...base, command_id: "d" }, false],
    ["другое имя", { ...base, name: "project.unbind" }, false],
    ["другая область", { ...base, scope: { project: "q" } }, false],
    ["другое тело", { ...base, payload: { a: 1, b: 3 } }, false],
    ["другой expected_rev", { ...base, expected_rev: 2 }, false],
    ["без expected_rev", { ...base, expected_rev: undefined }, false],
  ])("%s", (_name, other, same) => {
    expect(projectIntent(other as never) === projectIntent(base as never)).toBe(same);
  });

  it("равенство намерений совпадает с равенством хэшей запроса у одного субъекта", async () => {
    const first = { ...newProject(), command_id: "01930000-0000-7000-b000-0000000000ee" };
    await k.call(first);
    expect((await k.call(first)).status).toBe("ok");
    for (const other of [{ ...first, payload: newProject("x").payload }, { ...first, scope: { project: "p" } }, { ...first, expected_rev: 1 }]) {
      expect((await k.call(other)).error?.code).toBe("command_id_reused");
    }
  });
});
