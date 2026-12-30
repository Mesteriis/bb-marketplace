// Мир тестов P7-14: настоящая база, граница, сторож прав и хранилище проверки; наблюдение подаёт тест ячейкой.
import { checkStore } from "../../src/composition/checks.ts";
import type { AdmissionDeps, AdmissionRule } from "../../src/core/application/admission.ts";
import type { CommandActor, CommandScope } from "../../src/core/application/envelope.ts";
import { checkRunGoal } from "../../src/core/application/ops/checks.ts";
import { createCheckOperations, authorizeWithGuard, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createSnapshotLoader, ownNodeId } from "../../src/core/application/ops/snapshot.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS, type PermissionAction } from "../../src/core/application/permissions/vocab.ts";
import { createOperationRegistry, type OperationContext } from "../../src/core/application/registry.ts";
import type { Guard } from "../../src/core/application/execute.ts";
import type { Result } from "../../src/core/application/result.ts";
import type { CheckObservation, FileAnswer } from "../../src/core/ports/file-check.ts";
import type { Sanitizer } from "../../src/core/storage/sanitizer.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";
import { createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "./ops-kit.ts";

export const SHA = "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263";
export const CANDIDATE = "files:2b45b48929bf96ff00f5ded4efd15403342a7ae327906353ce61d92e71971661";

export const file = (path: string, over: Partial<Extract<FileAnswer, { kind: "content" }>> = {}): FileAnswer =>
  ({ kind: "content", path: `/w/t1/${path}`, content: "Готово: отчёт", contentEncoding: "utf8", sha256: SHA, sizeBytes: 24, ...over });

export interface Send {
  readonly scope?: CommandScope;
  /** `null` — без `expected_rev`. */
  readonly expected_rev?: number | null;
  readonly actor?: CommandActor;
  readonly command_id?: string;
}

function seedBase(k: Kit, run: (sql: string, params?: (string | number | null)[]) => unknown): void {
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key!, value!]);
  }
  k.seedCampaign("c1");
  run("UPDATE campaign SET contract_rev_id = 'cr1' WHERE id = 'c1'");
  run("INSERT INTO requirement (id, campaign_id, code, text, status, created_at, updated_at, created_by) VALUES ('rq1', 'c1', 'R1', 'т', 'active', 1, 1, 'seed')");
  k.seedTask("t1", { phase: "ready", created_by: "owner" });
}

/** Дополнительные участки приложения (P7-06): операции задач и проверки на том же стороже. */
export type Register = (registry: ReturnType<typeof createOperationRegistry>, guard: Guard, observation: () => CheckObservation | undefined) => void;

/** Профиль агента мира — по имени субъекта; у пользователя его нет. */
export const profileOfActor = (ctx: OperationContext): string | undefined => (ctx.actor.kind === "agent" ? `prof-${ctx.actor.id}` : undefined);

/** Приложение с настоящими сторожем прав и хранилищем; наблюдение отдаёт переданная ячейка. */
function applicationOf(k: Kit, observation: () => CheckObservation | undefined, extra: Register | undefined, agentActions: readonly PermissionAction[] | undefined, ownerProofEnabled = true) {
  const open = createSnapshotLoader({
    controllerOf: ownNodeId,
    profileLayers: ({ actor }) => ({
      layers: actor.kind === "agent" && agentActions !== undefined ? { ...OPEN_LAYERS, role: { allow: agentActions.map((action) => ({ action })) } } : OPEN_LAYERS,
      invariantClass: "ordinary", ...(actor.kind === "agent" ? { profileId: `prof-${actor.id}` } : {}),
    }),
  });
  const guard = createPermissionGuard({ loadSnapshot: open, ownerConfigured: () => true, ownerProofEnabled }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createCheckOperations({ authorize: authorizeWithGuard(guard), store: checkStore, observation }));
  extra?.(registry, guard, observation);
  let ids = 0;
  const application = k.application({
    uow: k.uow, registry, guard, originNodeId: "n1", now: () => k.clock.now,
    newId: () => `01930000-0000-7000-800c-${String(++ids).padStart(12, "0")}`, reportPersistFailure: () => undefined,
  });
  return { guard, application };
}

const revisionOf = (over: Send, current: () => number) => (over.expected_rev === null ? {} : { expected_rev: over.expected_rev ?? current() });

export interface WorldOptions {
  readonly port?: (port: SqlPort) => SqlPort;
  readonly observation?: () => CheckObservation | undefined;
  readonly sanitizer?: Sanitizer;
  readonly register?: Register;
  /** Действия роли агента; по умолчанию слои открыты. */
  readonly agentActions?: readonly PermissionAction[];
  /** «Операции владельца»; по умолчанию открыты. */
  readonly ownerProofEnabled?: boolean;
}

export function checksWorld(options: WorldOptions = {}) {
  const { observation: given, register, agentActions, ownerProofEnabled, ...kit } = options;
  const k: Kit = createOpsKit(kit);
  const run = (sql: string, params: (string | number | null)[] = []) => k.st.port.run(sql, params);
  seedBase(k, run);
  let cell: CheckObservation | undefined;
  const { guard, application } = applicationOf(k, given ?? (() => cell), register, agentActions, ownerProofEnabled);

  let commands = 0;
  const nextId = () => `01930000-0000-7000-800d-${String(++commands).padStart(12, "0")}`;
  const rev = () => k.row<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev;
  const envelope = (name: string, payload: unknown, over: Send = {}) => ({
    command_id: over.command_id ?? nextId(), name, scope: over.scope ?? { task: "t1" }, payload, issued_at: k.clock.now, correlation_id: "corr",
    ...revisionOf(over, rev),
  });
  const send = (name: string, payload: unknown, over: Send = {}): Result => application.execute(envelope(name, payload, over), over.actor ?? OWNER);

  const add = (path = "REPORT.md", over: Send & { text?: string; expect?: unknown } = {}) =>
    send("criteria.modify", { change: "add", text: over.text ?? "Файл отчёта создан", check: { path, expect: over.expect ?? { kind: "contains", value: "Готово" } } }, over);
  const criteria = () => k.uow.read((rd) => checkStore.mandatoryCriteria(rd, "t1"));

  /** Пуск и сдача: попытка `at1` с тредом `th1` на узле `n1`, host `h1`, фаза `review`. */
  const submit = (attempt = "at1", state = "finished", no = 1) => {
    k.seedAttempt("t1", attempt, state, { no });
    run("UPDATE execution_attempt SET host_id = 'h1', thread_node_id = 'n1', thread_id = ?, effective_config_id = ? WHERE id = ?", [`th${no}`, `cfg-${attempt}`, attempt]);
    run("INSERT INTO effective_agent_config (id, attempt_id, config_hash, snapshot_json, created_at, updated_at, created_by) VALUES (?, ?, ?, '{}', 1, 1, 'seed')", [`cfg-${attempt}`, attempt, `hash-${attempt}`]);
    run("UPDATE task SET phase = 'review' WHERE id = 't1'");
  };

  const observe = (commandId: string, answers: Readonly<Record<string, FileAnswer>> = {}, over: Partial<CheckObservation> = {}): CheckObservation => {
    const task = k.row<{ current_attempt_id: string }>("SELECT current_attempt_id FROM task WHERE id = 't1'")!;
    const attempt = k.row<{ thread_id: string; host_id: string }>("SELECT thread_id, host_id FROM execution_attempt WHERE id = ?", [task.current_attempt_id]);
    return {
      commandId, attemptId: task.current_attempt_id, threadId: attempt?.thread_id ?? "", attemptHostId: attempt?.host_id ?? "",
      lastRunNo: k.uow.read((rd) => checkStore.lastRunNo(rd, "t1")),
      environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" },
      criteria: criteria().map((c) => ({
        criterionId: c.id, version: c.version, path: c.expect?.path ?? "",
        read: { hostId: "h1", rootPath: "/w/t1", answer: answers[c.expect?.path ?? ""] ?? file(c.expect?.path ?? "") },
      })),
      versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" }, simulated: false, startedAt: 10, finishedAt: 11, ...over,
    };
  };

  /** `check.run` с наблюдением этой команды; `cellOf` подменяет его. */
  const check = (answers: Readonly<Record<string, FileAnswer>> = {}, over: Send & { cell?: Partial<CheckObservation> | null } = {}): Result => {
    const command_id = over.command_id ?? nextId();
    cell = over.cell === null ? undefined : observe(command_id, answers, over.cell);
    try {
      return send("check.run", {}, { ...over, command_id });
    } finally {
      cell = undefined;
    }
  };

  const deps: AdmissionDeps = {
    read: (fn) => k.uow.read(fn), boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof, guard, now: () => k.clock.now,
  };
  const rule: AdmissionRule = { name: "check.run", action: "check.run", goal: checkRunGoal(checkStore) };

  const count = (table: string) => k.rows(`SELECT 1 AS x FROM ${table}`).length;
  const snapshot = () => ["criterion", "criterion_check", "check_run", "check_result", "evidence", "event"].map(count);
  return {
    k, run, send, add, check, observe, submit, criteria, rev, count, snapshot, nextId, envelope, deps, rule, application,
    setCell: (value: CheckObservation | undefined) => void (cell = value),
    close: () => k.close(),
  };
}
