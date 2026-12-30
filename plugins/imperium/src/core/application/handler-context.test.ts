// P3B-05d (T1436, А): обработчик видит замороженные копии. Событие, `command_log`, сверка ревизии и вложенная проверка права
// идут по значениям, которые установило ядро.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { ChannelEvidence } from "./envelope.ts";
import { operationError, OperationError } from "./errors.ts";
import { createApplication, type GuardRequest } from "./execute.ts";
import { authorizeWithGuard } from "./ops/register.ts";
import { createOperationRegistry, type OperationContext, type OperationHandler } from "./registry.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "work" });
  k.seedAttempt("t1", "att-1", "running");
  k.subjects.bindThread("att-1", "th-1");
  k.subjects.permanent("att-1", "exec-7");
});
afterEach(() => k.close());

const COMMAND = "01930000-0000-7000-9000-0000000000a1";
const sent = () => ({
  command_id: COMMAND, name: "task.probe", scope: { task: "t1", project: "p1" }, payload: { list: [{ a: 1 }], nested: { b: 2 } },
  expected_rev: 7, issued_at: 3, correlation_id: "corr-1", causation_id: "cause-1",
});

function run(handler: OperationHandler, evidence: ChannelEvidence) {
  const asked: GuardRequest[] = [];
  const registry = createOperationRegistry();
  registry.registerOperation("task.probe", handler, "task.update");
  let n = 0;
  const app = createApplication({
    uow: k.uow, registry, originNodeId: "node-1", now: () => 10_000, newId: () => `p-${++n}`, reportPersistFailure: () => undefined,
    guard: (request) => (asked.push(request), { allowed: true }), boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
  });
  return { result: app.execute(sent(), evidence), asked };
}

/** Пробует записать, удалить и добавить поле в каждом объекте контекста; возвращает пройденные пути и те, что поддались. */
function probe(value: object, path: string, visited: string[], open: string[]): void {
  const record = value as Record<string, unknown>;
  if (Reflect.defineProperty(record, "added", { value: 1, configurable: true, enumerable: true })) open.push(`${path}.+`);
  for (const key of Object.keys(record).filter((name) => name !== "added")) {
    const at = `${path}.${key}`;
    const held = record[key];
    visited.push(at);
    if (Reflect.set(record, key, "подмена")) {
      open.push(at);
      Reflect.set(record, key, held);
    }
    if (Reflect.deleteProperty(record, key)) {
      open.push(`${at} (удаление)`);
      Reflect.set(record, key, held);
    }
    // `tx` — сам порт базы, не значение команды.
    if (typeof held === "object" && held !== null && key !== "tx") probe(held, at, visited, open);
  }
}

const ENVELOPE = [
  "command_id", "name", "scope", "scope.project", "scope.task", "actor", "expected_rev", "payload", "payload.list", "payload.list.0",
  "payload.list.0.a", "payload.nested", "payload.nested.b", "issued_at", "correlation_id", "causation_id",
];
const AGENT = ["assurance", "attempt_id", "env_mode", "id", "id_permanent", "kind", "thread_ref", "thread_ref.localId", "thread_ref.nodeId", "via"];
const OWNER = ["assurance", "env_mode", "id", "kind", "via"];
const COMMON_FACTS = ["facts", "facts.assurance", "facts.basis", "facts.commandId", "facts.ownerProof", "facts.requestHash"];
const paths = (actor: readonly string[], facts: readonly string[]) => [
  "tx", "envelope", "actor", "now", "attemptId", "newId", "checkRev",
  ...ENVELOPE.map((p) => `envelope.${p}`),
  ...actor.flatMap((p) => [`actor.${p}`, `envelope.actor.${p}`]),
  ...facts,
].sort();

const SUBJECTS = [
  {
    kind: "агент своей попытки",
    evidence: () => k.subjects.tool("th-1"),
    paths: () => paths(AGENT, [...COMMON_FACTS, "facts.basis.id", "facts.basis.profileRevisionId", "facts.basis.taskId", "facts.basis.type"]),
    actor: { assurance: "A1attested", attempt_id: "att-1", env_mode: "P", id: "exec-7", id_permanent: true, kind: "agent", thread_ref: { localId: "th-1", nodeId: "node-1" }, via: "tool" },
  },
  {
    kind: "владелец с подписью",
    evidence: () => k.subjects.rpc(k.subjects.proof(sent())),
    paths: () => paths(OWNER, [...COMMON_FACTS, "facts.ownerProof.envMode", "facts.ownerProof.kind", "facts.ownerProof.not_after"]),
    actor: { assurance: "A2", env_mode: "P", id: "owner", kind: "user", via: "ui" },
  },
] as const;

const record = () => ({
  event: k.row("SELECT actor_json, command_id, action, correlation_id, causation_id FROM event"),
  log: k.row<{ actor_json: string; name: string; expected_rev: number }>("SELECT actor_json, name, expected_rev FROM command_log")!,
});

describe.each(SUBJECTS)("контекст обработчика: $kind", (subject) => {
  it("ни одно поле не меняется; событие и command_log несут исходные значения", () => {
    const visited: string[] = [];
    const open: string[] = [];
    const { result } = run((ctx) => {
      probe(ctx, "", visited, open);
      ctx.checkRev(7);
      return { entityRefs: [] };
    }, subject.evidence());
    expect(open).toEqual([]);
    expect(visited.map((p) => p.slice(1)).sort()).toEqual(subject.paths());
    expect(result.status).toBe("ok");
    const { event, log } = record();
    expect(event).toEqual({ actor_json: log.actor_json, command_id: COMMAND, action: "task.probe", correlation_id: "corr-1", causation_id: "cause-1" });
    expect(JSON.parse(log.actor_json)).toStrictEqual(subject.actor);
    expect([log.name, log.expected_rev]).toEqual(["task.probe", 7]);
  });

  it("постоянный отказ после попытки подмены: command_log несёт исходного субъекта", () => {
    const { result } = run((ctx) => {
      Reflect.set(ctx.actor, "id", "другой");
      Reflect.set(ctx.envelope, "name", "other.name");
      throw new OperationError(operationError("task_closed", { phase: "archived" }));
    }, subject.evidence());
    expect(result).toMatchObject({ status: "rejected", error: { code: "task_closed" } });
    const { log } = record();
    expect(JSON.parse(log.actor_json)).toStrictEqual(subject.actor);
    expect(log.name).toBe("task.probe");
  });

  it("ревизию нельзя снять из конверта и тем обойти сверку", () => {
    const { result } = run((ctx) => {
      Reflect.set(ctx.envelope, "expected_rev", undefined);
      return { entityRefs: [] };
    }, subject.evidence());
    expect(result).toMatchObject({ status: "rejected", error: { code: "rev_unchecked" } });
  });

  it("вложенная проверка права: из производного контекста берётся только область цели", () => {
    const forged = { kind: "user", id: "другой", via: "ui", assurance: "A2" } as const;
    let inner: unknown;
    const spy = (request: GuardRequest) => (inner = request, { allowed: true } as const);
    const { asked } = run((ctx) => {
      const derived: OperationContext = {
        ...ctx, actor: forged, now: 1, attemptId: "att-9", facts: undefined,
        envelope: { ...ctx.envelope, name: "other.name", actor: forged, scope: { task: "t2" } },
      };
      authorizeWithGuard(spy)(derived, "task.update");
      ctx.checkRev(7);
      return { entityRefs: [] };
    }, subject.evidence());
    const outer = asked[0]!;
    expect(inner).toMatchObject({ action: "task.update", name: "task.probe", scope: { task: "t2" }, now: 10_000 });
    expect((inner as GuardRequest).actor).toBe(outer.actor);
    expect((inner as GuardRequest).attemptId).toBe(outer.attemptId);
    expect((inner as GuardRequest).facts).toBe(outer.facts);
  });
});
