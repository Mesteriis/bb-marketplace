// P3B-05: схемы вызовов RPC, CLI и tools и таблица «операция × транспорт». Перечни набраны вручную по ADR-0006 §3, карточке
// (N-07, D330, D341, D358, T380) и `permissions.md` §3 — не выведены из проверяемых таблиц.
import { afterEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { APPLICATION_KEYS } from "../../i18n/keys/application.ts";
import { DEPARTMENT_TEMPLATES, DEPARTMENTS } from "../permissions/templates.ts";
import { OPERATION_ACTIONS } from "../ops/operation-actions.ts";
import { A0_ACTIONS, ACCEPTANCE_ACTIONS, actionClass, actionSubjects, PERMISSION_ACTIONS, type PermissionAction } from "../permissions/vocab.ts";
import { CLI_PAYLOADS, parseCliCall } from "./cli-schemas.ts";
import { EXPOSURE, isExposed, PENDING_OPERATIONS, toolActions, toolOperations } from "./exposure.ts";
import { REVISION_AT_ENTRY } from "./connected.ts";
import { parseCall, parseRpcCall, PAYLOAD_SCHEMAS, RPC_PAYLOADS, type ParsedCall, type TransportIds } from "./rpc-schemas.ts";
import { parseToolCall, TOOL_PAYLOADS } from "./tool-schemas.ts";

const words = (text: string) => text.trim().split(/\s+/);

const CATALOG = words(`
  freeze_new launch.unfreeze request_stop revoke_authority
  task.create task.update task.transition task.assign task.handoff task.accept task.pause task.resume task.cancel task.archive task.dependency_replace
  task.dependency_add task.estimate.set task.estimate.get project.bind project.unbind project.introduce project.scheme.compose view.filter view.history view.search context.request
  change.create change.analyze change.decide question.ask question.answer result.report review.request review.verify review.reject
  campaign.pause campaign.resume campaign.finish backup.run backup.verify export.run
  profile.create profile.clone profile.edit profile.validate profile.publish profile.archive profile.export profile.import profile.trial
  skill.bind mcp.bind mcp.grant mcp.revoke mcp.test
  node.preflight node.request_admission node.admit node.drain node.revoke node.quarantine_release
  controller.transfer_plan controller.transfer_commit
  special.assassinorum.propose special.assassinorum.authorize special.assassinorum.create upstream.check upstream.decide
  reconcile.resolve
  campaign.create attempt.start effects.release criteria.modify check.run node.admit_local role.create role.resources.set role.save role.copy
  team.limits.set launch.settings.set
  pipeline.run.create pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose
  pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete pipeline.run.delete.selected
  pipeline.create pipeline.save pipeline.copy pipeline.archive`);

/** Обработчика ещё нет: заглушка, ни одного транспорта; справа — карточка, которая заменяет заглушку схемой (T1252 п.3). */
const PENDING: Readonly<Record<string, string>> = Object.fromEntries(Object.entries({
  "P3D-05d": "revoke_authority",
  "P6B-03": "task.handoff",
  "P6B-07": "question.ask",
  "P8-02b": "backup.run backup.verify",
  "P8-03": "export.run",
  "P6A-10": "profile.clone skill.bind mcp.bind mcp.grant mcp.revoke mcp.test",
  "P6A-11": "profile.export profile.import",
  "P31-04": "node.preflight node.request_admission node.admit node.drain node.revoke node.quarantine_release",
  "P31-11": "controller.transfer_plan controller.transfer_commit",
  "P6B-08": "special.assassinorum.propose special.assassinorum.authorize special.assassinorum.create",
  "P8-05": "upstream.check upstream.decide",
  "P3D-03b": "reconcile.resolve",
}).flatMap(([card, names]) => words(names).map((name) => [name, card])));

/** Операции с обработчиком: `ops/register.ts` (22), остановка и заморозка (2), оценка (2), проекты (2), настройки состава и пуска (2) и проверка (2). */
const HANDLED = words(`
  freeze_new launch.unfreeze request_stop
  task.create task.update task.transition task.assign task.accept task.pause task.resume task.cancel task.archive task.dependency_replace
  task.dependency_add task.estimate.set task.estimate.get project.bind project.unbind project.introduce project.scheme.compose view.filter view.history view.search context.request result.report change.create change.analyze change.decide question.answer
  review.request review.verify review.reject
  campaign.pause campaign.resume campaign.finish campaign.create profile.create profile.edit profile.validate profile.publish profile.archive profile.trial attempt.start effects.release criteria.modify check.run node.admit_local role.create role.resources.set role.save role.copy team.limits.set launch.settings.set
  pipeline.run.create pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose
  pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete pipeline.run.delete.selected
  pipeline.create pipeline.save pipeline.copy pipeline.archive`);

/** Каналы по карточке и ADR: заявлены и для ожидающих, действуют с появлением схемы. */
const DECLARED_CLI = words(`freeze_new request_stop task.pause task.estimate.get view.filter view.history view.search context.request
  campaign.pause pipeline.run.pause`);
/** Подключено к панели (`connected.ts`), в порядке каталога. */
const OPEN_RPC = words(`freeze_new launch.unfreeze request_stop task.create task.update task.transition task.assign task.accept task.cancel task.archive project.bind
  project.unbind project.introduce project.scheme.compose view.filter view.history change.create change.analyze change.decide question.answer review.verify review.reject profile.create profile.edit profile.validate profile.publish profile.archive profile.trial campaign.create attempt.start
  effects.release criteria.modify check.run node.admit_local role.create role.resources.set role.save role.copy team.limits.set launch.settings.set
  pipeline.run.create pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose
  pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete pipeline.run.delete.selected
  pipeline.create pipeline.save pipeline.copy pipeline.archive`);
const OPEN_TOOL = words("task.transition result.report review.verify");

let ids = 0;
const IDS: TransportIds = { now: () => 500, newCommandId: () => `01930000-0000-7000-a000-${String(++ids).padStart(12, "0")}` };
const COMMAND = "01930000-0000-7000-9000-000000000001";

const rpc = (name: string, input: Record<string, unknown> = {}) =>
  parseRpcCall(name, { command_id: COMMAND, scope: {}, payload: {}, ...input }, IDS);
/** Разбор по самим схемам: форма тела отложенной операции проверяется, хотя транспорт её закрыл. */
const shaped = (name: string, input: Record<string, unknown> = {}, transport: "rpc" | "cli" | "tool" = "rpc") =>
  parseCall(transport, PAYLOAD_SCHEMAS, name, { command_id: COMMAND, scope: {}, payload: {}, ...input }, IDS);
const envelopeOf = (parsed: ParsedCall) => {
  if (!parsed.ok) throw new Error(`отказ: ${parsed.error.code} ${JSON.stringify(parsed.error.params)}`);
  return parsed.envelope;
};
const refusal = (code: string, field: string) => ({ ok: false, error: { code, i18n_key: `error.${code}`, params: { field }, retryable: false } });

it("вердикт пропускает наблюдения требования в схеме RPC и инструментов", () => {
  const proofs = [{ id: "R1", state: "prepared", command: 2, observed: "Сохраняется одна запись" }];
  const input = { scope: { task: "t1" }, expected_rev: 1, payload: { result: "pass", proofs } };
  const expected = { result: "pass", proofs: [{ id: "R1", state: "prepared", command: 2, observed: "Сохраняется одна запись" }] };
  expect(envelopeOf(shaped("review.verify", input)).payload).toEqual(expected);
  expect(envelopeOf(parseToolCall("review.verify", input, IDS)).payload).toEqual(expected);
});

describe("полнота схем (проверка 1; T1252 п.3)", () => {
  it("у каждой операции каталога есть схема, лишних нет", () => {
    expect(CATALOG.filter((name) => !Object.hasOwn(PAYLOAD_SCHEMAS, name))).toStrictEqual([]);
    expect(Object.keys(PAYLOAD_SCHEMAS).sort()).toStrictEqual([...CATALOG].sort());
    expect(CATALOG).toHaveLength(97);
  });

  it("каждая операция таблицы «операция → действие» есть в каталоге", () => {
    expect(Object.keys(OPERATION_ACTIONS).filter((name) => !CATALOG.includes(name))).toStrictEqual([]);
  });

  it("операция — либо с обработчиком и настоящей схемой, либо в списке ожидающих", () => {
    expect(CATALOG.filter((name) => !HANDLED.includes(name)).sort()).toStrictEqual(Object.keys(PENDING).sort());
  });

  it("список ожидающих может только сокращаться, владелец операции не меняется", () => {
    expect(Object.entries(PENDING_OPERATIONS).filter(([name, card]) => PENDING[name] !== card)).toStrictEqual([]);
    expect(Object.keys(PENDING_OPERATIONS)).toHaveLength(28);
  });

  it.each(Object.keys(PENDING))("%s: заглушка отклоняет любое тело, и пустое тоже", (name) => {
    for (const payload of [{}, { to: "x" }, "x", null, undefined]) {
      expect(PAYLOAD_SCHEMAS[name as keyof typeof PAYLOAD_SCHEMAS].safeParse(payload).success).toBe(false);
    }
  });

  it.each(Object.keys(PENDING))("%s: ни один транспорт не выставляет", (name) => {
    for (const transport of ["rpc", "cli", "tool"] as const) expect(isExposed(name, transport)).toBe(false);
    for (const parse of [parseRpcCall, parseCliCall, parseToolCall]) {
      expect(parse(name, { command_id: COMMAND, scope: {}, payload: {} }, IDS))
        .toMatchObject({ ok: false, error: { code: "unknown_operation", params: { name } } });
    }
  });
});

describe("таблица «операция × транспорт»", () => {
  const declared = (channel: "rpc" | "cli" | "tool") => CATALOG.filter((name) => EXPOSURE[name as keyof typeof EXPOSURE].includes(channel));

  it("помечает каждую операцию каталога и ничего сверх", () => {
    expect(Object.keys(EXPOSURE).sort()).toStrictEqual([...CATALOG].sort());
  });

  it("панели заявлены все операции, действуют — подключённые, и каждая из них с обработчиком", () => {
    // Связь карточек заявки даёт только политика конвейера: канала у неё нет (К6, T1575).
    expect(declared("rpc")).toStrictEqual(CATALOG.filter((name) => name !== "task.dependency_add"));
    expect(CATALOG.filter((name) => isExposed(name, "rpc"))).toStrictEqual(OPEN_RPC);
    expect(Object.keys(RPC_PAYLOADS)).toStrictEqual(OPEN_RPC);
    expect(OPEN_RPC.filter((name) => !HANDLED.includes(name))).toStrictEqual([]);
  });

  it("CLI: литеральный список (N-07)", () => {
    expect(declared("cli")).toStrictEqual(DECLARED_CLI);
    expect(CATALOG.filter((name) => isExposed(name, "cli"))).toStrictEqual(["pipeline.run.pause"]);
    expect(Object.keys(CLI_PAYLOADS)).toStrictEqual(["pipeline.run.pause"]);
  });

  it("CLI не содержит govern, admin и разрешающих: только действия набора A0", () => {
    for (const name of DECLARED_CLI) expect(A0_ACTIONS.has((OPERATION_ACTIONS[name] ?? name) as PermissionAction), name).toBe(true);
  });

  it("tools: действуют два инструмента исполнителя", () => {
    expect(CATALOG.filter((name) => isExposed(name, "tool"))).toStrictEqual(OPEN_TOOL);
    expect(Object.keys(TOOL_PAYLOADS)).toStrictEqual(OPEN_TOOL);
  });

  it("tools: у каждой заявленной действие выдаётся агенту, не admin, govern — только приёмка", () => {
    for (const name of declared("tool")) {
      const action = (OPERATION_ACTIONS[name] ?? name) as PermissionAction;
      expect(actionSubjects(action), name).toContain("agent");
      expect(actionClass(action), name).not.toBe("admin");
      if (actionClass(action) === "govern") expect(ACCEPTANCE_ACTIONS.has(action), name).toBe(true);
    }
  });

  it("review.verify — панели и инструменту проверяющего (К5, T1575)", () => {
    expect(EXPOSURE["review.verify"]).toStrictEqual(["rpc", "tool"]);
  });

  it.each(["task.dependency_replace", "project.bind", "project.unbind", "reconcile.resolve", "revoke_authority", "task.accept", "review.reject"])(
    "%s заявлена только панели (D330, D358, T380, P3D-05b, D985)", (name) => {
      expect(EXPOSURE[name as keyof typeof EXPOSURE]).toStrictEqual(["rpc"]);
    });

  it("привязка проекта (P3B-09): тело только из идентификаторов и имени; факты репозитория — invalid_input с полем", () => {
    const body = { new_project_name: "web", node_id: "node-1", bb_project_id: "bb-web" };
    expect(envelopeOf(rpc("project.bind", { payload: body, expected_rev: 0 })).payload).toStrictEqual(body);
    expect(envelopeOf(rpc("project.unbind", { payload: { binding_id: "b" }, expected_rev: 1 })).payload).toStrictEqual({ binding_id: "b" });
    // T1552: отвязка подключена; без увиденной ревизии привязки транспорт её не берёт.
    expect(rpc("project.unbind", { payload: { binding_id: "b" } })).toMatchObject({ ok: false, error: { params: { field: "expected_rev" } } });
    for (const field of ["repo_identity_hash", "source_ref", "base_commit", "replaces"]) {
      expect(rpc("project.bind", { payload: { ...body, [field]: "x" } })).toStrictEqual(refusal("invalid_input", "payload"));
    }
    expect(rpc("project.bind", { payload: { ...body, node_id: undefined } })).toStrictEqual(refusal("invalid_input", "payload.node_id"));
    for (const [name, open] of [["project.bind", true], ["project.unbind", true]] as const) {
      expect([isExposed(name, "rpc"), isExposed(name, "cli"), isExposed(name, "tool")]).toStrictEqual([open, false, false]);
    }
  });

  it("замечание возврата — непустое и не длиннее 4000 знаков (T1552-r1)", () => {
    const send = (comment: string) => rpc("review.reject", { scope: { task: "t1" }, payload: { comment }, expected_rev: 1 });
    expect(send("а".repeat(4000)).ok).toBe(true);
    expect(send("а".repeat(4001))).toMatchObject(refusal("invalid_input", "payload.comment"));
    expect(send("  ")).toMatchObject(refusal("invalid_input", "payload.comment"));
  });

  it("замена зависимости: тело {from, to}, to обязателен и может быть null (P3B-04g)", () => {
    const body = (payload: unknown) => shaped("task.dependency_replace", { scope: { task: "B" }, payload, expected_rev: 4 });
    expect(envelopeOf(body({ from: "A", to: "C" })).payload).toStrictEqual({ from: "A", to: "C" });
    expect(envelopeOf(body({ from: "A", to: null })).payload).toStrictEqual({ from: "A", to: null });
    expect(body({ from: "A" })).toMatchObject(refusal("invalid_input", "payload.to"));
    expect(body({ from: "A", to: "C", extra: 1 })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(body({ from: "A B", to: "C" })).toMatchObject(refusal("invalid_envelope", "payload.from"));
    expect(body({ from: "A", to: "" })).toMatchObject({ ok: false });
    for (const parse of [parseRpcCall, parseCliCall, parseToolCall]) {
      expect(parse("task.dependency_replace", { command_id: COMMAND, scope: { task: "B" }, payload: { from: "A", to: "C" } }, IDS))
        .toMatchObject({ ok: false, error: { code: "unknown_operation" } });
    }
  });

  it("снятие удержания (P3D-01d): тело {boot_id, pending_hash}, только панель", () => {
    const body = { boot_id: "b1", pending_hash: "915ca4cf87b8e7a7cfaf2295a7015100ec1677560b4b535bbc208a4e668a2832" };
    const release = (payload: unknown) => rpc("effects.release", { scope: { node: "n1" }, payload });
    expect(envelopeOf(release(body)).payload).toStrictEqual(body);
    for (const payload of [{ boot_id: "b1" }, { pending_hash: body.pending_hash }, { ...body, force: true }, { ...body, pending_hash: "915c" }]) {
      expect(release(payload)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
    // Идентификатор запуска — идентификатор конверта: пустой отклоняет уже он.
    expect(release({ ...body, boot_id: "" })).toMatchObject(refusal("invalid_envelope", "payload.boot_id"));
    expect([isExposed("effects.release", "rpc"), isExposed("effects.release", "cli"), isExposed("effects.release", "tool")]).toStrictEqual([true, false, false]);
  });

  it("оценка: set — панель и инструмент, get — ещё и CLI (D341); в 06-1 обе отложены", () => {
    expect(EXPOSURE["task.estimate.set"]).toStrictEqual(["rpc", "tool"]);
    expect(EXPOSURE["task.estimate.get"]).toStrictEqual(["rpc", "cli", "tool"]);
    for (const name of ["task.estimate.set", "task.estimate.get"]) {
      for (const transport of ["rpc", "cli", "tool"] as const) expect(isExposed(name, transport)).toBe(false);
    }
  });

  it.each(["task.delete", "owner.unlock", "__proto__", "constructor", "toString", ""])(
    "%j без пометки не доступна ни одному транспорту", (name) => {
      for (const transport of ["rpc", "cli", "tool"] as const) expect(isExposed(name, transport)).toBe(false);
      for (const parse of [parseRpcCall, parseCliCall, parseToolCall]) {
        expect(parse(name, { command_id: COMMAND, scope: {}, payload: {} }, IDS))
          .toMatchObject({ ok: false, error: { code: "unknown_operation", params: { name }, retryable: false } });
      }
    });

  it("операция не этого транспорта отклоняется до разбора тела", () => {
    expect(parseCliCall("task.create", { scope: {}, payload: { title: 5 } }, IDS))
      .toMatchObject({ ok: false, error: { code: "unknown_operation", params: { name: "task.create" } } });
  });
});

describe("каталог инструментов по правам (проверка 4)", () => {
  const RESEARCHER_ACTIONS = ["task.view", "context.request", "comment.add", "history.view", "journal.view"];

  it("«Исследователь»: действия равны литеральному списку шаблона permissions.md §3", () => {
    expect(toolActions(DEPARTMENT_TEMPLATES.free_traders.base)).toStrictEqual(RESEARCHER_ACTIONS);
  });

  it("«Исследователь»: в 06-1 инструментов у этих действий нет", () => {
    expect(toolOperations(DEPARTMENT_TEMPLATES.free_traders.base)).toStrictEqual([]);
  });

  it.each([...DEPARTMENTS])("%s: административных операций в каталоге нет", (department) => {
    const catalog = [...toolActions(DEPARTMENT_TEMPLATES[department].base), ...toolOperations(DEPARTMENT_TEMPLATES[department].base)];
    expect(catalog.filter((name) => ["node.admit", "grant.expand", "budget.raise", "release.publish", "mcp.grant"].includes(name))).toStrictEqual([]);
  });

  it("даже ревизия со всеми действиями словаря не получает admin, recovery и govern владельца", () => {
    const actions = toolActions(PERMISSION_ACTIONS);
    expect(actions.filter((a) => ["admin", "recovery"].includes(actionClass(a as PermissionAction)))).toStrictEqual([]);
    expect(actions.filter((a) => actionClass(a as PermissionAction) === "govern")).toStrictEqual(["review.verify", "acceptance.record"]);
    expect(toolOperations(PERMISSION_ACTIONS)).toStrictEqual(OPEN_TOOL);
  });

  it("без действий каталог пуст", () => {
    expect(toolActions([])).toStrictEqual([]);
    expect(toolOperations([])).toStrictEqual([]);
  });
});

describe("проверка тела (проверка 5)", () => {
  it.each([
    ["task.create", { title: 5 }, "payload.title"],
    ["task.create", {}, "payload.title"],
    ["task.create", { title: "t", priority: "1" }, "payload.priority"],
    ["task.create", { title: "t", actor: "owner" }, "payload"],
    ["task.update", { priority: 1.5 }, "payload.priority"],
    ["task.update", {}, "payload"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", actor_id: "owner" }, "payload"],
    ["task.transition", { to: "done" }, "payload.to"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: 2 }, "payload.assignee_node_id"],
    ["task.pause", { pause_by: "owner_signed" }, "payload"],
    ["task.resume", { force: true }, "payload"],
    ["task.estimate.set", { plan_rev: 0, min_s: "60", likely_s: 120, max_s: 300, hard_bounds: false }, "payload.min_s"],
    ["task.estimate.set", { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false, stages: [[1, 1]] }, "payload.stages.0.0"],
    ["task.estimate.set", { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false, given_by_kind: "owner" }, "payload"],
    ["task.estimate.get", { rev: 0 }, "payload.rev"],
    ["view.filter", { limit: 201 }, "payload.limit"],
    ["view.history", { limit: 0 }, "payload.limit"],
    ["view.search", { query: "  " }, "payload.query"],
    ["context.request", { missing: [] }, "payload.missing"],
    ["result.report", { result: "accepted" }, "payload.result"],
    // P6A-12 (11): полномочия назначения — закрытый объект с одним необязательным ключом.
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", authority: { scope: {} } }, "payload.authority"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", authority: { review_tasks: ["t"], granted_by_command: "c" } }, "payload.authority"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", authority: { review_tasks: [] } }, "payload.authority.review_tasks"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", authority: { review_tasks: ["t", "t"] } }, "payload.authority.review_tasks"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", authority: { review_tasks: [2] } }, "payload.authority.review_tasks.0"],
  ])("%s %o — invalid_input в %s", (name, payload, field) => {
    expect(shaped(name, { payload, expected_rev: 1 })).toStrictEqual(refusal("invalid_input", field));
  });

  it.each([{}, { review_tasks: ["t2", "t3"] }])("task.assign с полномочиями %o принимается как есть", (authority) => {
    const payload = { profile_revision_id: "r", assignee_node_id: "n", authority };
    expect(envelopeOf(rpc("task.assign", { payload, expected_rev: 1 })).payload).toStrictEqual(payload);
  });

  it.each([
    [{ scope: "x" }, "scope"],
    [{ expected_rev: "1" }, "expected_rev"],
    [{ expected_rev: -1 }, "expected_rev"],
    [{ command_id: undefined }, "command_id"],
    [{ payload: undefined }, "payload"],
  ])("конверт вызова %o — invalid_input в %s", (input, field) => {
    expect(rpc("task.create", { payload: { title: "t" }, ...input })).toStrictEqual(refusal("invalid_input", field));
  });

  it.each([{ task: "x", tsak: "y" }, { tsak: "x" }, { task: "x", actor: "a" }])("область с неизвестным ключом %o — отказ", (scope) => {
    for (const transport of ["rpc", "cli", "tool"] as const) {
      expect(shaped("task.pause", { scope }, transport)).toStrictEqual(refusal("invalid_input", "scope"));
    }
  });

  it.each([undefined, null, "x", []])("вход %o не объект — invalid_input", (input) => {
    expect(parseRpcCall("task.create", input, IDS)).toStrictEqual(refusal("invalid_input", "input"));
  });
});

describe("тела операций оценки принимаются как есть", () => {
  it.each([
    ["task.estimate.set", { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false, stages: [["author", 1]], note: "n" }],
    ["task.estimate.get", {}],
    ["task.estimate.get", { rev: 2 }],
  ])("%s %o", (name, payload) => {
    expect(envelopeOf(shaped(name, { payload })).payload).toStrictEqual(payload);
  });
});

describe("отказ транспорта имеет строку (T203 F-09)", () => {
  it.each(["error.invalid_input", "error.invalid_envelope", "error.unknown_operation"])("ключ %s заведён в области application", (key) => {
    expect(APPLICATION_KEYS).toContain(key);
  });
});

describe("идентификаторы вызова (T257 R-19, N-04)", () => {
  it.each(["campaign", "project", "task", "node"])("scope.%s с символом нулевой ширины — invalid_envelope", (key) => {
    expect(rpc("task.create", { scope: { [key]: "p1\u200b" }, payload: { title: "t" } })).toStrictEqual(refusal("invalid_envelope", `scope.${key}`));
  });

  it.each([
    ["task.assign", { profile_revision_id: "r 1", assignee_node_id: "n1" }, "payload.profile_revision_id"],
    ["task.create", { title: "t", parent_id: "p1\u200b" }, "payload.parent_id"],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n", assignee_host_id: "h 1" }, "payload.assignee_host_id"],
  ])("%s: идентификатор в теле %o — invalid_envelope", (name, payload, field) => {
    expect(rpc(name, { payload, expected_rev: 1 })).toStrictEqual(refusal("invalid_envelope", field));
  });

  it.each(["c 1", "c1\u200b", "", "a".repeat(129)])("correlation_id %j — invalid_envelope", (correlation_id) => {
    expect(rpc("task.create", { correlation_id, payload: { title: "t" } })).toStrictEqual(refusal("invalid_envelope", "correlation_id"));
  });

  it("годный correlation_id панели попадает в конверт без изменения", () => {
    expect(envelopeOf(rpc("task.create", { correlation_id: "Corr-1", payload: { title: "t" } })).correlation_id).toBe("Corr-1");
  });

  it("значение идентификатора не меняется: UUID в верхнем регистре проходит как есть (T1252 п.2)", () => {
    const UPPER = "01930000-0000-7000-8000-00000000ABCD";
    expect(envelopeOf(rpc("task.create", { command_id: UPPER, scope: { project: UPPER }, payload: { title: "T", parent_id: UPPER } })))
      .toMatchObject({ command_id: UPPER, scope: { project: UPPER }, payload: { title: "T", parent_id: UPPER } });
  });
});

describe("конверт транспорта (T203 F-01, T217)", () => {
  it("RPC: command_id панели сохраняется; субъект, уровень и время из тела не переносятся", () => {
    const input = {
      command_id: COMMAND, name: "task.cancel", scope: { task: "x" }, payload: { to: "review" }, expected_rev: 2, issued_at: 9,
      actor: { assurance: "A2" }, assurance: "A2",
    };
    expect(envelopeOf(parseRpcCall("task.transition", input, IDS))).toStrictEqual({
      command_id: COMMAND, name: "task.transition", scope: { task: "x" }, payload: { to: "review" }, expected_rev: 2, issued_at: 500,
      correlation_id: COMMAND,
    });
  });

  it.each(["cli", "tool"] as const)("%s: command_id создаёт транспорт на каждое намерение", (transport) => {
    const input = { scope: { task: "x" } };
    const first = envelopeOf(shaped("task.pause", input, transport)).command_id;
    const second = envelopeOf(shaped("task.pause", input, transport)).command_id;
    expect(new Set([first, second, COMMAND]).size).toBe(3);
  });
});

describe("через execute", () => {
  let kit: Kit | undefined;
  afterEach(() => kit?.close());
  const seeded = () => {
    kit = createOpsKit();
    kit.seedCampaign("c1");
    kit.seedTask("x", { phase: "work" });
    return kit;
  };
  /** Описание субъекта CLI без треда — такого, каким его устанавливает граница. */
  const cliActor = (): CommandActor => ({ kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" });

  /** Обвязка, принимающая описание субъекта: в `execute` уходит свидетельство. */
  const described = () => {
    const base = seeded();
    return { ...base, app: { execute: (raw: unknown, actor: CommandActor) => base.app.execute(raw, base.evidence(actor, raw as Parameters<Kit["evidence"]>[1])) } };
  };

  it("CLI: после отказа retryable=false повтор намерения идёт с новым command_id и исполняется", () => {
    const k = described();
    const call = () => envelopeOf(shaped("task.pause", { scope: { task: "z" } }, "cli"));
    const refused = call();
    expect(k.app.execute(refused, cliActor())).toMatchObject({ status: "rejected", error: { retryable: false } });
    k.seedTask("z", { phase: "work" });
    expect(k.app.execute(refused, cliActor()).status).toBe("rejected");
    const retry = call();
    expect(retry.command_id).not.toBe(refused.command_id);
    expect(k.app.execute(retry, cliActor()).status).toBe("ok");
  });

  it.each([
    ["task.create", { campaign: "c1", project: "p1" }, { title: "Новая", priority: 1 }],
    ["task.update", { task: "x" }, { title: "Другая" }],
    ["task.transition", { task: "x" }, { to: "review" }],
    ["task.assign", { task: "x" }, { profile_revision_id: "rev-1", assignee_node_id: "node-2", authority: {}, side_effecting: false }],
    ["task.pause", { task: "x" }, {}],
    ["task.cancel", { task: "x" }, {}],
    ["task.archive", { task: "x" }, {}],
    ["campaign.pause", { campaign: "c1" }, {}],
    ["campaign.finish", { campaign: "c1" }, {}],
    ["view.filter", {}, { phase: "work", limit: 5 }],
    ["view.search", {}, { query: "Задача" }],
    ["view.history", { task: "x" }, { limit: 5 }],
    ["context.request", { task: "x" }, { missing: ["схема"], question: "где?" }],
    ["result.report", { task: "x" }, { result: "pass", summary: "готово", command: "npm test" }],
  ])("%s: тело, принятое транспортом, принимает и обработчик", (name, scope, payload) => {
    const k = described();
    // Ревизия — только там, где панель обязана её назвать; у посеянной задачи она первая.
    const rev = REVISION_AT_ENTRY.required.includes(name) ? { expected_rev: 1 } : {};
    const envelope = envelopeOf(shaped(name, { scope, payload, ...rev }));
    expect(k.app.execute(envelope, { kind: "user", id: "owner", via: "ui", assurance: "A2" }).error?.code).not.toBe("invalid_payload");
  });
});
