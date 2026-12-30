// P3B-04: регистрация по таблице действий (D10), закрытый перечень кодов отказа (R-18), ключи i18n кодов (F-09).
import { afterEach, describe, expect, it } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, OWNER, REAL_FREEZE, type Kit, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { buildProof } from "../../../../tests/support/assurance-kit.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ChannelEvidence, CommandActor, CommandScope } from "../envelope.ts";
import { createApplication, type Guard } from "../execute.ts";
import type { RightEntry } from "../permissions/effective.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry, PROTECTED_OPERATIONS } from "../registry.ts";
import type { PreparedTransition, TransitionPreparation } from "./task.ts";
import { OperationError, operationError } from "../errors.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { createResumeFacts } from "./recompute.ts";
import { authorizeWithGuard, createTaskCampaignOperations, factHandler, registerCatalogOperations, type OperationRegistrar, type ProtectedDef } from "./register.ts";

/** Карточка P3B-04, «Выход»: операции этого пакета (14) и действия права по таблице D10. */
const EXPECTED: Record<string, string> = {
  "task.create": "task.create", "task.update": "task.update", "task.transition": "task.update", "task.assign": "task.assign",
  "task.pause": "task.pause", "task.cancel": "task.cancel", "task.archive": "task.archive",
  "campaign.pause": "campaign.pause", "campaign.finish": "campaign.finish",
  "view.filter": "task.view", "view.history": "history.view", "view.search": "task.view",
  "context.request": "context.request", "result.report": "result.report",
  "task.accept": "acceptance.record", "task.dependency_add": "task.update",
};


const deps = { freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED, authorize: () => ({ allowed: true as const }) };
const recorder = () => {
  const seen: { name: string; handler: OperationHandler; action: string; immediate?: boolean }[] = [];
  const registrar: OperationRegistrar = {
    registerOperation: (name, handler, action, immediate) => void seen.push({ name, handler, action, immediate }),
  };
  return { seen, registrar };
};

describe("регистрация операций P3B-04", () => {
  it("регистрирует ровно 16 операций карточек с действиями из таблицы", () => {
    const { seen, registrar } = recorder();
    registerCatalogOperations(registrar, createTaskCampaignOperations(deps));
    expect(Object.fromEntries(seen.map((s) => [s.name, s.action]))).toEqual(EXPECTED);
    expect(seen).toHaveLength(16);
  });
  it("R-18: код вне закрытого перечня — отказ регистрации, ничего не зарегистрировано", () => {
    const { seen, registrar } = recorder();
    const bad = [{ name: "task.update", handler: () => ({ entityRefs: [] }), errors: ["no_such_code"] as never }];
    expect(() => registerCatalogOperations(registrar, bad)).toThrow(/no_such_code.*вне закрытого перечня/);
    expect(seen).toHaveLength(0);
  });
  it("операция вне каталога ADR-0006 §3 не регистрируется (действия по умолчанию нет)", () => {
    const { registrar } = recorder();
    expect(() => registerCatalogOperations(registrar, [{ name: "task.fly", handler: () => ({ entityRefs: [] }), errors: [] }])).toThrow(/task\.fly/);
  });
  it("R-18: код, брошенный вне объявленного перечня, — программная ошибка, объявленный проходит как отказ домена", () => {
    const { seen, registrar } = recorder();
    const thrower = (code: string): OperationHandler => () => {
      throw new OperationError(operationError(code));
    };
    registerCatalogOperations(registrar, [
      { name: "task.update", handler: thrower("task_closed"), errors: [] },
      { name: "task.create", handler: thrower("task_closed"), errors: ["task_closed"] },
    ]);
    const ctx = {} as OperationContext;
    expect(() => (seen[0] as { handler: OperationHandler }).handler(ctx)).toThrow(/нет в её перечне отказов/);
    expect(() => (seen[1] as { handler: OperationHandler }).handler(ctx)).toThrow(OperationError);
  });
});

describe("регистрация task.dependency_replace (P3B-04g)", () => {
  const withFacts = { ...deps, resumeFacts: createResumeFacts(() => undefined as never) };

  it("только при порте полного снимка: действие change.decide; признак immediate — у записей графа", () => {
    const { seen, registrar } = recorder();
    registerCatalogOperations(registrar, createTaskCampaignOperations(withFacts));
    expect(seen).toHaveLength(19);
    expect(seen.filter((s) => s.immediate === true).map((s) => [s.name, s.action]))
      .toEqual([["task.dependency_add", "task.update"], ["task.dependency_replace", "change.decide"]]);
  });

  it("закрытый перечень кодов операции", () => {
    const def = createTaskCampaignOperations(withFacts).find((d) => d.name === "task.dependency_replace");
    expect(def?.errors).toEqual([
      "scope_required", "scope_mismatch", "invalid_payload", "task_not_found", "task_closed", "dependency_not_found",
      "dependency_replace_not_allowed", "dependency_target_invalid", "dependency_cycle", "task_graph_corrupt", "limit_exceeded",
      "core_unavailable", "permission_denied",
    ]);
  });
});

describe("P3B-13: право по факту защищённой операции", () => {
  let k: Kit;
  afterEach(() => k.close());

  const AREA = { project: "p1", campaign: "c1", task: "t1" };
  const TRANSITION = PROTECTED_OPERATIONS["task.transition"]!;
  const ERRORS = ["invalid_payload", "task_not_found", "scope_required", "scope_mismatch", "attempt_mismatch"] as const;
  const BOTH: RightEntry[] = [{ action: "task.update" }, { action: "review.request" }];

  /** Задача t1 с идущей попыткой агента `d` и соседняя t2; приложение — с названными определениями и слоем роли. */
  function world(phase = "work"): void {
    k = createOpsKit();
    k.seedCampaign("c1");
    k.seedTask("t1", { phase });
    k.seedTask("t2", { phase: "work" });
    k.seedAttempt("t1", "att-d", phase === "review" ? "finished" : "running");
  }
  function guardOf(allow: readonly RightEntry[], override?: Guard): Guard {
    const real = createPermissionGuard({
      loadSnapshot: () => ({ layers: { ...OPEN_LAYERS, role: { allow } }, invariantClass: "ordinary", profileId: "p" }),
      ownerConfigured: () => true, ownerProofEnabled: true,
    }).forExecute;
    return override ?? real;
  }
  function application(registry: ReturnType<typeof createOperationRegistry>, guard: Guard) {
    let id = 0;
    const app = k.application({
      uow: k.uow, registry, guard, originNodeId: "node-1", now: () => 10_000, reportPersistFailure: () => undefined,
      newId: () => `01930000-0000-7000-800b-${String(++id).padStart(12, "0")}`,
    });
    let command = 0;
    // Возврат на доработку просит владелец: у агента завершённой попытки основания уже нет.
    return (to: string, name = "task.transition", scope: CommandScope = AREA, actor: CommandActor = to === "work" ? OWNER : agent("d")) => app.execute(
      { command_id: `01930000-0000-7000-800c-${String(++command).padStart(12, "0")}`, name, scope, payload: { to }, issued_at: 1, correlation_id: "corr" },
      actor,
    );
  }
  const doubled = (prepare: TransitionPreparation, guard: Guard): ProtectedDef =>
    ({ name: "task.transition", declaration: TRANSITION, prepare, errors: [...ERRORS], authorize: authorizeWithGuard(guard) });
  function double(prepare: TransitionPreparation, allow: readonly RightEntry[] = BOTH) {
    const guard = guardOf(allow);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [doubled(prepare, guard)]);
    return application(registry, guard);
  }
  const author: TransitionPreparation = ({ ctx }) => ({ author: { actor_id: ctx.actor.id, attempt_id: ctx.attemptId } });
  const state = () => [
    k.rows("SELECT id, phase, rev, current_attempt_id FROM task WHERE id IN ('t1', 't2') ORDER BY id"),
    k.rows("SELECT id, task_id, attempt_no FROM execution_attempt ORDER BY id"),
    k.row("SELECT (SELECT COUNT(*) FROM event) AS events, (SELECT COUNT(*) FROM outbox) AS intents, (SELECT COUNT(*) FROM command_log) AS commands"),
  ];
  const broken = { status: "rejected", error: { code: "internal_error" } };

  it("тип обработчика писателя не даёт (проба типов)", () => {
    world();
    const writer: TransitionPreparation = ({ reader }) => {
      // @ts-expect-error — у читателя нет записи
      reader.run("UPDATE task SET phase = 'work' WHERE id = 't2'");
      return {};
    };
    const before = state();
    expect(double(writer)("review")).toMatchObject(broken);
    expect(state()).toEqual(before);
  });

  it.each([
    ["запись через get", (reader: SqlReader) => reader.get("UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id")],
    ["запись через all с WITH", (reader: SqlReader) => reader.all("WITH x AS (SELECT 1) UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id")],
  ] as const)("обход типов — %s: исключение, изменений 0", (_name, write) => {
    world();
    const before = state();
    const run = double(({ reader, ctx }) => {
      write(reader);
      return { author: { actor_id: ctx.actor.id, attempt_id: ctx.attemptId } };
    });
    expect(run("review")).toMatchObject(broken);
    expect(state()).toEqual(before);
  });

  it("на записи читатель бросает сам: перехваченное исключение ничего не записывает", () => {
    world();
    const thrown: boolean[] = [];
    const run = double((input) => {
      try {
        input.reader.get("UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id");
        thrown.push(false);
      } catch {
        thrown.push(true);
      }
      return author(input);
    });
    expect(run("review").status).toBe("ok");
    expect(thrown).toEqual([true]);
    expect(k.row("SELECT phase, rev FROM task WHERE id = 't2'")).toEqual({ phase: "work", rev: 1 });
  });

  const ROW = { assignment_id: "as-t1", node_id: "node-2", host_id: null, fence_epoch: 4, fence_attempt: 2, attempt_no: 2 };
  it.each<[string, string, string, unknown]>([
    ["лишнее поле", "work", "review", { author: { actor_id: "d" }, task_id: "t2" }],
    ["автор при цели work", "ready", "work", { author: { actor_id: "d" } }],
    ["нет автора при цели review", "work", "review", {}],
    ["новая попытка при цели review", "work", "review", { author: { actor_id: "d" }, attempt: ROW }],
    ["приёмка при цели work", "ready", "work", { acceptance: {} }],
    ["возврат без новой попытки", "review", "work", {}],
    ["попытка чужого назначения", "review", "work", { attempt: { ...ROW, assignment_id: "as-t2" } }],
    ["лишнее поле попытки", "review", "work", { attempt: { ...ROW, task_id: "t2" } }],
    ["не объект", "work", "review", "готово"],
  ])("подготовленное изменение вне закрытой формы (%s) → internal_error", (_name, phase, to, change) => {
    world(phase);
    k.seedAttempt("t2", "att-2", "running");
    const before = state();
    expect(double(() => change as PreparedTransition)(to)).toMatchObject(broken);
    expect(state()).toEqual(before);
  });

  it("запись общего кода сверяется со снимком: записано не то, что требовалось, → internal_error", () => {
    world();
    const guard = guardOf(BOTH);
    const captured = recorder();
    registerCatalogOperations(captured.registrar, [doubled(author, guard)]);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    const handler = captured.seen[0]!.handler;
    registry.registerOperation("test.transition", (ctx) => handler({
      ...ctx, tx: { ...ctx.tx, updateByRev: (update) => ctx.tx.updateByRev({ ...update, set: { ...update.set, phase: "work" } }) },
    }), "task.update");
    const before = state();
    expect(application(registry, guard)("review", "test.transition")).toMatchObject(broken);
    expect(state()).toEqual(before);
  });

  it("в ответе и событии из задач только цель; право по факту проверено на области из снимка", () => {
    world();
    const asked: unknown[] = [];
    const real = guardOf(BOTH);
    const spy: Guard = (request) => (asked.push([request.action, request.scope]), real(request));
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [doubled(author, spy)]);
    expect(application(registry, spy)("review", "task.transition", { task: "t1" }).entity_refs).toEqual([{ type: "task", id: "t1", rev: 2 }]);
    expect(JSON.parse(k.row("SELECT entity_refs_json FROM event")!.entity_refs_json as string)).toEqual([{ type: "task", id: "t1", rev: 2 }]);
    expect(asked).toContainEqual(["review.request", { task: "t1", project: "p1", campaign: "c1" }]);
  });

  it("без права по факту обработчик не вызывается: перехватывать отказ ему нечем", () => {
    world();
    let called = 0;
    const run = double((input) => {
      called += 1;
      return author(input);
    }, [{ action: "task.update" }]);
    expect(run("review")).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(called).toBe(0);
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "work" });
  });

  it.each(["not_granted", "snapshot_unavailable"])("отказ по факту (%s) тот же, что первичный отказ того же действия", (reason) => {
    world();
    const guard: Guard = (request) => (request.action === "review.request" ? { allowed: false, code: reason, params: { layer: "role" } } : { allowed: true });
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [doubled(author, guard)]);
    registry.registerOperation("test.submit", () => ({ entityRefs: [] }), "review.request");
    const run = application(registry, guard);
    const literal = {
      code: "permission_denied", i18n_key: "error.permission_denied", params: { reason, layer: "role" }, retryable: reason === "snapshot_unavailable",
    };
    expect(run("review").error).toEqual(literal);
    expect(run("review", "test.submit").error).toEqual(literal);
  });

  it("возврат на доработку: новая попытка и указатель записаны общим кодом, иных изменений нет", () => {
    world("review");
    const guard = guardOf([{ action: "task.update" }]);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED, authorize: authorizeWithGuard(guard) }));
    const assignments = k.rows("SELECT * FROM assignment");
    const others = k.rows("SELECT * FROM task WHERE id <> 't1'");
    expect(application(registry, guard)("work").status).toBe("ok");
    const task = k.row<{ phase: string; rev: number; current_attempt_id: string }>("SELECT phase, rev, current_attempt_id FROM task WHERE id = 't1'")!;
    expect([task.phase, task.rev]).toEqual(["work", 2]);
    expect(k.rows("SELECT id, task_id, attempt_no, execution_state, fence_attempt FROM execution_attempt ORDER BY attempt_no")).toEqual([
      { id: "att-d", task_id: "t1", attempt_no: 1, execution_state: "finished", fence_attempt: 1 },
      { id: task.current_attempt_id, task_id: "t1", attempt_no: 2, execution_state: "queued", fence_attempt: 2 },
    ]);
    expect([k.rows("SELECT * FROM assignment"), k.rows("SELECT * FROM task WHERE id <> 't1'")]).toEqual([assignments, others]);
  });

  function checked(precheck: NonNullable<ProtectedDef["precheck"]>) {
    const guard = guardOf(BOTH);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [{ ...doubled(author, guard), precheck }]);
    return application(registry, guard);
  }

  it.each<[string, NonNullable<ProtectedDef["precheck"]>]>([
    ["run", (ctx) => void ctx.tx.run("UPDATE task SET phase = 'review' WHERE id = 't2'")],
    ["get", (ctx) => void ctx.tx.get("UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id")],
    ["all с WITH", (ctx) => void ctx.tx.all("WITH x AS (SELECT 1) UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id")],
  ])("precheck писать не может (%s): internal_error, изменений 0", (_name, write) => {
    world();
    const before = state();
    expect(checked(write)("review")).toMatchObject(broken);
    expect(state()).toEqual(before);
  });

  it("precheck и подготовка получают один вид читателя: в контексте только get и all", () => {
    world();
    const seen: unknown[] = [];
    const shape = (ctx: OperationContext) => [Object.keys(ctx.tx).sort(), Object.isFrozen(ctx), Object.isFrozen(ctx.tx)];
    const guard = guardOf(BOTH);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [{
      ...doubled((input) => (seen.push(shape(input.ctx), input.ctx.tx === (input.reader as unknown)), author(input)), guard),
      precheck: (ctx) => void seen.push(shape(ctx)),
    }]);
    expect(application(registry, guard)("review").status).toBe("ok");
    const reader = [["all", "get"], true, true];
    expect(seen).toEqual([reader, reader, true]);
  });

  it("снимок цели и разобранное тело неизменяемы", () => {
    world();
    const thrown: boolean[] = [];
    const attempt = (write: () => void) => {
      try {
        write();
        thrown.push(false);
      } catch {
        thrown.push(true);
      }
    };
    const run = double((input) => {
      attempt(() => void ((input.task as { rev: number }).rev = 7));
      attempt(() => void ((input.payload as { to: string }).to = "work"));
      return author(input);
    });
    expect(run("review").status).toBe("ok");
    expect(thrown).toEqual([true, true]);
  });

  const weaker = { ...TRANSITION, requires: () => [] };
  it.each<[string, (def: ProtectedDef) => void]>([
    ["подменена декларация", (def) => void Object.assign(def, { declaration: weaker })],
    ["подменён проверяющий", (def) => void Object.assign(def, { authorize: () => ({ allowed: true }) })],
  ])("после регистрации %s: право по факту действует прежнее", (_name, tamper) => {
    world();
    const guard = guardOf([{ action: "task.update" }]);
    const def = doubled(author, guard);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, [def]);
    tamper(def);
    expect(application(registry, guard)("review")).toMatchObject({ error: { code: "permission_denied", params: { reason: "not_granted" } } });
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "work" });
  });

  it("после регистрации изменён сам объект декларации: право по факту действует прежнее", () => {
    world();
    const guard = guardOf([{ action: "task.update" }]);
    const declaration = { ...TRANSITION };
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registry.registerOperation("test.publish", factHandler(
      { name: "test.publish", declaration, prepare: author, errors: [...ERRORS], authorize: authorizeWithGuard(guard) }, "task.update",
    ), "task.update");
    declaration.requires = () => [];
    expect(application(registry, guard)("review", "test.publish")).toMatchObject({ error: { code: "permission_denied" } });
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "work" });
  });

  describe("регистрация защищённого имени", () => {
    const registry = () => createOperationRegistry({ actions: PERMISSION_ACTIONS });
    const bound = (name = "task.transition", declaration = TRANSITION) =>
      factHandler({ name, declaration, prepare: () => ({}), errors: [] }, "task.update");
    const refused = /защищённ/;

    it("обработчик без обёртки фактов отклонён, в том числе через определение без декларации", () => {
      world();
      expect(() => registry().registerOperation("task.transition", () => ({ entityRefs: [] }), "task.update")).toThrow(refused);
      expect(() => registerCatalogOperations(registry(), [{ name: "task.transition", handler: () => ({ entityRefs: [] }), errors: [] }])).toThrow(refused);
    });

    it("обёртка для другого имени, с чужим действием или декларацией отклонена", () => {
      world();
      expect(() => registry().registerOperation("task.transition", bound("test.other"), "task.update")).toThrow(refused);
      expect(() => registry().registerOperation("test.other", bound(), "task.update")).toThrow(refused);
      expect(() => registry().registerOperation("task.transition", bound(), "task.view")).toThrow(refused);
      // Обёртка с чужим первичным действием не проходит и тогда, когда регистрируют тем же действием.
      expect(() => registry().registerOperation("task.transition", factHandler(
        { name: "task.transition", declaration: TRANSITION, prepare: () => ({}), errors: [] }, "task.view"), "task.view")).toThrow(refused);
      expect(() => registry().registerOperation("task.transition", bound("task.transition", { ...TRANSITION, requires: () => [] }), "task.update")).toThrow(refused);
      // И под незащищённым именем обёртка годится только с тем действием, для которого собрана.
      expect(() => registry().registerOperation("test.other", bound("test.other"), "task.view")).toThrow(refused);
      expect(() => registry().registerOperation("test.other", bound("test.other"), "task.update")).not.toThrow();
      expect(() => registry().registerOperation("task.transition", bound(), "task.update")).not.toThrow();
    });

    // T1494-rev п. 1: форма тела закреплена за именем, её не выбирает само определение.
    const checked = (name: string) => ({
      name, declaration: PROTECTED_OPERATIONS[name]!, check: () => ({}), apply: () => ({ entityRefs: [] }), errors: [],
    });
    const moved = (name: string) => ({ name, declaration: PROTECTED_OPERATIONS[name]!, prepare: () => ({}), errors: [] });

    it.each([
      ["переход формой check/apply", () => checked("task.transition")],
      ["публикация формой перехода", () => moved("profile.publish")],
      ["переход с обоими телами сразу", () => ({ ...moved("task.transition"), ...checked("task.transition") })],
    ] as const)("чужая форма тела отклонена: %s", (_name, definition) => {
      world();
      const target = registry();
      expect(() => registerCatalogOperations(target, [definition()])).toThrow(refused);
      expect(target.names()).toEqual([]);
    });

    it("своя форма каждого защищённого имени принята", () => {
      world();
      const target = registry();
      registerCatalogOperations(target, [moved("task.transition"), checked("profile.publish")]);
      expect(target.names()).toEqual(["task.transition", "profile.publish"]);
    });
  });

  // T1494-rev п. 1: `WITH … UPDATE` проходит читателя, поэтому запись из проверок ловит счётчик изменённых строк.
  describe("проверки формы check/apply не пишут", () => {
    const run = (check: (ctx: OperationContext) => object) => {
      const guard = guardOf(BOTH);
      const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
      registry.registerOperation("test.publish", factHandler({
        name: "test.publish", declaration: { ...TRANSITION, requires: () => [] }, check, apply: () => ({ entityRefs: [] }), errors: [],
      }, "task.update"), "task.update");
      return application(registry, guard)("review", "test.publish");
    };

    it.each(["get", "all"] as const)("запись через %s с WITH: команда падает, изменений 0", (method) => {
      world();
      const before = state();
      expect(run(({ tx }) => {
        tx[method]("WITH x AS (SELECT 1) UPDATE task SET phase = 'review' WHERE id = 't2' RETURNING id");
        return {};
      })).toMatchObject(broken);
      expect(state()).toEqual(before);
    });

    it("чтение через WITH проходит", () => {
      world();
      expect(run(({ tx }) => ({ row: tx.get("WITH x AS (SELECT 1 AS n) SELECT n FROM x") }))).toMatchObject({ status: "ok" });
    });
  });

  // (9а) Первичное действие класса operate, факт требует grant.expand класса admin: срок и вид — по самому строгому.
  describe("срок доказательства по действию факта", () => {
    const MINUTE = 60_000;
    const declaration = { action: "profile.publish" as const, payload: TRANSITION.payload, fact: TRANSITION.fact, requires: () => ["grant.expand" as const] };
    const envelope = { command_id: "01930000-0000-7000-800d-000000000001", name: "test.publish", scope: { task: "t1" }, payload: { to: "work" }, issued_at: 1, correlation_id: "corr" };
    function publish(evidence: () => ChannelEvidence) {
      const guard = guardOf([], createPermissionGuard({
        loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
      }).forExecute);
      const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
      registry.registerOperation("test.publish", factHandler(
        { name: "test.publish", declaration, prepare: () => ({}), errors: [], authorize: authorizeWithGuard(guard) }, "profile.publish",
      ), "profile.publish");
      return createApplication({
        uow: k.uow, registry, guard, originNodeId: "node-1", now: () => 10_000, newId: () => "n-1", reportPersistFailure: () => undefined,
        boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof,
      }).execute(envelope, evidence());
    }
    const signed = (ttl: number) => () => k.subjects.rpc(k.subjects.proof(envelope, { ttl }));
    const untouched = () => expect([k.row("SELECT phase, rev FROM task WHERE id = 't1'"), k.row("SELECT COUNT(*) AS n FROM event")])
      .toEqual([{ phase: "ready", rev: 1 }, { n: 0 }]);

    it.each([["срок 11 минут", signed(11 * MINUTE), "proof_ttl_too_long"]] as const)(
      "%s — отказ, изменение не применено, событий 0", (_name, evidence, reason) => {
        world("ready");
        expect(publish(evidence)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason } } });
        untouched();
      });

    it("срок ровно 10 минут — отказа по сроку нет", () => {
      world("ready");
      expect(publish(signed(10 * MINUTE)).status).toBe("ok");
    });
  });
});
