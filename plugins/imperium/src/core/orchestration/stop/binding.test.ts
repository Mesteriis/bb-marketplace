import { beforeEach, afterEach, expect, it, describe } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository, type OutboxRow } from "../../storage/outbox.ts";
import { createUnitOfWork, type Tx } from "../../storage/unit-of-work.ts";
import { bindInTx } from "../dispatch/registry.ts";
import { createDispatcher } from "../dispatcher/dispatcher.ts";
import { acceptResult } from "../fencing/accept-result.ts";
import { dispatchCancellation, sweepStops } from "./cancel.ts";
import { guardStop } from "./issue.ts";
import { requestStop, settleStop, acknowledgeStop } from "./request-stop.ts";

describe.each(["L","Rm"])("D210 %s", route => {
  let k: Kit, n: number, seq: number, calls: string[];
  const deps = { nodeId: route === "L" ? "node-2" : "node-1", clock: { now: () => 10000 }, newId: () => "stop-" + ++n };
  function run<T>(fn: (tx: Tx) => T) {
    const r = k.uow.run(fn);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.value;
  }
  const repo = () => createOutboxRepository(k.uow);
  const sweep = () => run(tx => dispatchCancellation(tx,deps,"t"));
  function bind(threadId: string, isRepeat = true) {
    const result = run(tx => bindInTx(tx,{ ...deps,nodeId:"node-2",uow:k.uow,createdBy:"test",newId:()=> "evt-" + ++seq },
      { dispatchId:"d",threadNodeId:"node-2",threadId,isRepeat,source:"spawn_response",threadMetadata:{state:"dispatch",
        value:{clusterId:"cl",dispatchId:"d",attemptId:"a",assignmentId:"as-t",epoch:0,fence:1,payloadHash:"hash"} } }));
    expect(result).toMatchObject({changed:isRepeat});
  }
  beforeEach(() => {
    n = seq = 0;
    calls = [];
    k = createOpsKit();
    k.seedCampaign("c1");
    k.seedTask("t",{phase:"work"});
    k.seedAttempt("t","a","running");
    k.st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,
      correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
      VALUES('d','cl','as-t','a',0,4,1,'origin','hash','executor','spawning',1,1,'test')`);
    // Производственный запуск всегда оставляет намерение; без него конфликт привязки не открывает раунд сверки (T1324-r1, F2).
    k.st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,correlation_id,state,attempts,created_at,updated_at,created_by)
      VALUES('spawn-d','thread.spawn','mutating','{"projectId":"p"}','dispatch:spawn:d','origin','done',1,1,1,'test')`);
    bind("A");
  });
  afterEach(() => k.close());
  function cancel() {
    expect(k.execute("task.cancel",{scope:{task:"t"}}).status).toBe("accepted_pending");
    sweep();
  }
  const proofs = () => k.rows("SELECT json_extract(payload_json,'$.thread_id') AS th FROM event WHERE action='thread_status' ORDER BY seq");
  const attempt = () => k.row("SELECT execution_state,rev,thread_id FROM execution_attempt");
  const deliveries = () => k.rows("SELECT id,correlation_id,state,last_error FROM outbox WHERE kind NOT IN ('request_stop','thread.spawn') ORDER BY rowid");
  function proof(row: OutboxRow, thread: string | null) {
    return run(tx => route === "L" ? settleStop(tx,deps,row,{status:"done",value:{status:"idle"}}) :
      acknowledgeStop(tx,deps,"node-2",{correlation_id:row.id,attempt_id:"a",assignment_id:"as-t",epoch:0,
        fence_epoch:4,fence_attempt:1,thread_id:thread,status:"idle",outcome:"confirmed"})).outcome;
  }
  async function tick(onCall = () => {}, outbox = repo()) {
    const h = createHarness();
    h.dispatcher.stop();
    const rows: OutboxRow[] = [];
    const dispatcher = createDispatcher({ recoverStops: () => undefined, ...deps,uow:k.uow,outbox,isReady:()=>true,safeMode:()=>null,
      threads:{ ...h.threads,async stopThread({threadId}) {
        calls.push(threadId); onCall(); return {ok:true,value:{status:"idle"}};
      } },
      federation:{async sendToNode(_,envelope) {
        calls.push(JSON.parse(envelope.payload).thread_id); onCall(); return {ok:true,value:{delivered:true}};
      }},
      onOutcome(row) { rows.push(row); } });
    dispatcher.start();
    try { return { summary:await dispatcher.tick(),rows }; }
    finally { dispatcher.stop(); h.close(); }
  }

  it("B1, T989-02: меняется только победитель — зовётся лишь B", async () => {
    cancel();
    bind("B");
    sweep(); sweep();
    expect((await tick()).summary.errors).toEqual([]);
    expect(calls).toEqual(["B"]);
    expect(deliveries()).toEqual([
      {id:"stop-1",correlation_id:"stop-1",state:"cancelled",last_error:"stop_binding_stale"},
      {id:"stop-2",correlation_id:"stop-2",state:"done",last_error:null}]);
    expect(k.row("SELECT state,last_error FROM outbox WHERE kind='request_stop'"))
      .toEqual({state:"cancelled",last_error:"expanded_request_stop"});
  });
  it("B1: смена до прохода без sweep — барьер не зовёт A, чужое исполнение не тронуто", async () => {
    k.seedTask("u",{phase:"work"});
    k.seedAttempt("u","b","running");
    const neighbour = () => k.row("SELECT execution_state,rev,thread_id,fence_attempt FROM execution_attempt WHERE id='b'");
    const before = neighbour();
    cancel(); bind("B");
    await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"failed",last_error:"stop_binding_stale"}]);
    sweep();
    await tick();
    expect(calls).toEqual(["B"]);
    expect(neighbour()).toEqual(before);
  });
  it("B6: откат транзакции смены адреса оставляет доставку A", async () => {
    cancel();
    const threads = () => k.rows("SELECT thread_id FROM execution_attempt");
    expect(k.uow.run(tx => {
      bindInTx(tx,{ ...deps,nodeId:"node-2",uow:k.uow,createdBy:"test",newId:()=> "evt-rollback" },
        { dispatchId:"d",threadNodeId:"node-2",threadId:"B",isRepeat:true,source:"spawn_response",threadMetadata:{state:"absent"} });
      dispatchCancellation(tx,deps,"t");
      tx.run("INSERT INTO task(id) VALUES ('t')");
    }).ok).toBe(false);
    expect(threads()).toEqual([{thread_id:"A"}]);
    await tick();
    expect(calls).toEqual(["A"]);
  });
  it("B1: первый конкурирующий ответ", async () => {
    cancel(); bind("B",false); sweep(); await tick();
    expect(calls).toEqual(["A"]);
  });
  it("B2, T989-01: V не переносится — B получает свою доставку и доказательство", async () => {
    cancel();
    const a = (await tick()).rows[0]!;
    expect(proof(a,"A")).toBe("confirmed");
    bind("B");
    const snapshot = attempt();
    expect(snapshot).toMatchObject({thread_id:"B",execution_state:"stopped"});
    expect(sweep().outcome).toBe("unconfirmed");
    sweep();
    expect(proofs()).toEqual([{th:"A"}]);
    const b = (await tick()).rows[0]!;
    expect(calls).toEqual(["A","B"]);
    expect(proof(b,"B")).toBe("confirmed");
    expect(proof(b,"B")).toBe("unconfirmed");
    expect(proofs()).toEqual([{th:"A"},{th:"B"}]);
    expect(attempt()).toEqual(snapshot);
    expect(sweep().outcome).toBe("confirmed");
  });
  it("B3: смена внутри claim без sweep",async () => {
    cancel();
    const db = repo();
    await tick(undefined,{...db,claim(now,limit){
      const res = db.claim(now,limit);
      if (res.ok && res.value.length) bind("B");
      return res;
    }});
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject([{state:"failed",last_error:"stop_binding_stale"}]);
  });
  it.each(["cancelled","failed"])("B5 T988-01: первая %s", prior => {
    run(tx => requestStop(tx,deps,"a",{ kind: "internal", step: "test" }));
    const db = repo();
    if (prior === "cancelled") expect(db.cancel("stop-1",{now:10000,error:"withdrawn"}).ok).toBe(true);
    else {
      db.claim(10000,1);
      expect(db.markFailed("stop-1",{now:10000,error:"rejected"}).ok).toBe(true);
    }
    cancel(); sweep(); sweep();
    expect(db.claim(10000,2)).toMatchObject({ok:true,value:[{id:"stop-2",correlationId:"stop-2"}]});
  });

  const recover = () => {
    k = {...k,uow:createUnitOfWork(k.st.port,()=>null)};
    expect(repo().recoverOnStart(10000).ok).toBe(true);
  };
  function restart() {
    recover();
    run(tx => sweepStops(tx,deps));
  }
  function twice() {
    restart();
    const snapshot = {attempt:attempt(), rows:deliveries(), proofs:proofs()};
    restart();
    expect({attempt:attempt(), rows:deliveries(), proofs:proofs()}).toEqual(snapshot);
  }
  const interrupted = () => tick(undefined,{...repo(),markDone:()=>({ok:false,error:{code:"conflict",message:"отказ"}})});

  it.each(["I","D","U","F","X"])("B3: смена из %s",async state => {
    cancel();
    const db = repo();
    if (state === "I") await tick(()=>bind("B"));
    else {
      if (state === "D") await tick();
      if (state === "U") { await interrupted(); recover(); }
      if (state === "X") expect(db.cancel("stop-1",{now:10000,error:"withdrawn"}).ok).toBe(true);
      if (state === "F") {
        db.claim(10000,1);
        expect(db.markFailed("stop-1",{now:10000,error:"rejected"}).ok).toBe(true);
      }
      bind("B");
    }
    sweep(); sweep();
    const b = (await tick()).rows[0]!;
    expect(calls).toEqual(["I","D","U"].includes(state) ? ["A","B"] : ["B"]);
    for (const address of ["A","B",null]) expect(proof({...b,id:"stop-1"},address)).toBe("unconfirmed");
    expect(proofs()).toEqual([]);
    expect(proof(b,"B")).toBe("confirmed");
  });

  it.each([true,false])("B3: A→B→A, промежуточный проход %s",async between => {
    run(tx=>requestStop(tx,deps,"a",{ kind: "internal", step: "test" }));
    const first = (await tick()).rows[0]!;
    expect(proof(first,"A")).toBe("confirmed");
    bind("B");
    if (between) restart();
    bind("A");
    twice();
    expect(proof(first,"A")).toBe("unconfirmed");
    const next = (await tick()).rows[0]!;
    expect(calls).toEqual(["A","A"]);
    expect(next.dedupeKey).toMatch(/:bound:\d+$/);
    expect(next.correlationId).not.toBe("stop-1");
    expect(proof(next,"A")).toBe("confirmed");
    expect(proofs()).toEqual([{th:"A"},{th:"A"}]);
  });

  it.each(["K-before","K-after","I-before","I-after"])("B4: %s",async point => {
    cancel();
    if (point.startsWith("K")) expect(repo().claim(10000,1)).toMatchObject({ok:true,value:[{id:"stop-1"}]});
    else {
      const stopped = await interrupted();
      expect(stopped.summary.errors).toEqual(["stop-1: markDone: conflict"]);
      expect(stopped.rows).toEqual([]);
    }
    if (point.endsWith("before")) bind("B");
    recover();
    expect(deliveries()).toMatchObject([{state:route === "L" ? "pending":"unknown"}]);
    if (point.endsWith("after")) bind("B");
    twice();
    expect(deliveries()).toMatchObject([{state:route === "L" ? "cancelled":"unknown"},{state:"pending"}]);
    await tick();
    expect(calls).toEqual(point.startsWith("K") ? ["B"]:["A","B"]);
  });

  it.each(["commit","expanded","done","proof"])("B4: обрыв после %s",async point => {
    expect(k.execute("task.cancel",{scope:{task:"t"}}).status).toBe("accepted_pending");
    if (point !== "commit") sweep();
    if (point === "done" || point === "proof") {
      const a = (await tick()).rows[0]!;
      if (point === "proof") expect(proof(a,"A")).toBe("confirmed");
    }
    twice();
    await tick();
    expect(calls).toEqual(["A"]);
    expect(proofs()).toEqual(point === "proof" ? [{th:"A"}] : []);
    bind("B"); twice(); await tick();
    expect(calls).toEqual(["A","B"]);
  });

  it("B4: самостоятельное W",async () => {
    k.st.port.run("UPDATE execution_attempt SET thread_id=NULL,thread_node_id=NULL");
    run(tx=>requestStop(tx,deps,"a",{ kind: "internal", step: "test" }));
    twice();
    expect(deliveries()).toEqual([]);
    expect(k.rows("SELECT result FROM event WHERE action='stop.requested'")).toEqual([{result:"unconfirmed"}]);
    k.st.port.run("UPDATE execution_attempt SET thread_id='A',thread_node_id='node-2'");
    twice(); await tick();
    expect(calls).toEqual(["A"]);
  });

  it("B5: отказ после присоединения",async () => {
    run(tx=>requestStop(tx,deps,"a",{ kind: "internal", step: "test" }));
    cancel();
    repo().claim(10000,1);
    expect(repo().markFailed("stop-1",{now:10000,error:"denied"}).ok).toBe(true);
    twice(); await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"failed"}]);
  });

  it.each(["target_node_id='other'","correlation_id='other'","causation_id='other'","dedupe_key='other'",
    "kind='thread.get'","effect_class='read'","payload_json='{}'"])("B6: повреждение %s",async patch => {
    cancel();
    k.st.port.run("UPDATE outbox SET "+patch+" WHERE id='stop-1'");
    await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject([{state:"failed",last_error:"stop_target_invalid"}]);
    expect(proofs()).toEqual([]);
  });

  it.each(["thread_id='B'","thread_node_id='other'","assignment_id='other'","epoch=1","fence_epoch=9","fence_attempt=8"])
  ("B6: реестр расходится %s",async patch => {
    cancel();
    k.st.port.run("UPDATE remote_dispatch SET "+patch);
    const before = attempt();
    await tick();
    expect(calls).toEqual([]);
    expect(attempt()).toEqual(before);
    expect(deliveries()).toMatchObject([{state:"failed",last_error:"stop_binding_stale"}]);
  });

  it("B6: откат смены",async () => {
    cancel(); bind("B");
    const before = deliveries();
    expect(k.uow.run(tx=>{
      dispatchCancellation(tx,deps,"t");
      tx.run("INSERT INTO task(id) VALUES ('t')");
    }).ok).toBe(false);
    expect(deliveries()).toEqual(before);
    twice(); await tick();
    expect(calls).toEqual(["B"]);
  });

  it("B4: V после аварии при записи транспорта",async () => {
    cancel();
    let claimed:OutboxRow|undefined;
    const db = repo();
    const results:string[] = [];
    const failure = await tick(()=>results.push(proof(claimed!,"A")),{
      ...db,claim(now,limit){
        const r = db.claim(now,limit);
        if (r.ok) claimed = r.value[0];
        return r;
      },
      markDone:()=>({ok:false,error:{code:"conflict",message:"отказ"}})
    });
    expect(failure.rows).toEqual([]);
    expect(results).toEqual(["confirmed"]);
    twice();
    expect(deliveries()).toMatchObject([{state:route === "L" ? "cancelled":"unknown"}]);
    await tick();
    expect(calls).toEqual(["A"]);
    expect(proofs()).toEqual([{th:"A"}]);
  });

  it("B6: invalid не передаёт отмену новому fence",async () => {
    cancel();
    k.st.port.run("UPDATE execution_attempt SET fence_attempt=2");
    const before = attempt();
    twice(); await tick();
    expect(deliveries()).toMatchObject([{state:"cancelled",last_error:"stop_binding_stale"}]);
    expect(calls).toEqual([]);
    expect(attempt()).toEqual(before);
  });

  it("B6: исторический stopped без свидетельства не переоткрывается, требование отмены держится до сверки",async () => {
    k.st.port.run("UPDATE execution_attempt SET execution_state='stopped'");
    run(tx => requestStop(tx,deps,"a",{ kind: "internal", step: "test" }));
    expect(k.rows("SELECT id FROM event WHERE action='stop.requested'")).toEqual([]);
    cancel(); twice();
    expect(deliveries()).toEqual([]);
    expect(k.row("SELECT state FROM outbox WHERE kind='request_stop'")).toEqual({state:"pending"});
    await tick();
    expect(calls).toEqual([]);
    expect(proofs()).toEqual([]);
  });

  it("B3: A→B→A, пока строка A уже взята — прежняя отказана как устаревшая, новая выдана один раз",async () => {
    cancel();
    const db = repo();
    let moved = false;
    const { summary } = await tick(undefined,{...db,claim(now,limit){
      const res = db.claim(now,limit);
      if (!moved && res.ok && res.value.length) {
        moved = true;
        bind("B"); sweep(); bind("A"); sweep();
      }
      return res;
    }});
    expect(summary.errors).toEqual([]);
    expect(calls).toEqual(["A"]);
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"failed",last_error:"stop_binding_stale"},
      {id:"stop-2",state:"cancelled",last_error:"stop_binding_stale"},{id:"stop-3",state:"done"}]);
  });

  it("B6: строка вернулась в pending после начатого вызова — прежний ответ не доказательство",async () => {
    cancel();
    let claimed:OutboxRow|undefined;
    const db = repo();
    await tick(undefined,{...db,claim(now,limit){
      const res = db.claim(now,limit);
      if (res.ok) claimed = res.value[0] ?? claimed;
      return res;
    },markDone:()=>({ok:false,error:{code:"conflict",message:"отказ"}})});
    recover();
    // Локальная idempotent уже pending; удалённая unknown возвращается только после сверки absent_confirmed.
    if (route === "Rm") expect(repo().release("stop-1",{now:10000,nextAt:10000,reconciliation:"absent_confirmed"}).ok).toBe(true);
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"pending"}]);
    expect(proof(claimed!,"A")).toBe("unconfirmed");
    expect(proofs()).toEqual([]);
    expect(attempt()).toMatchObject({execution_state:"stop_requested"});
  });

  it("B6: stale при подмене только реестра после done",async () => {
    cancel();
    const a = (await tick()).rows[0]!;
    k.st.port.run("UPDATE remote_dispatch SET thread_id='B'");
    expect(proof(a,"A")).toBe("unconfirmed");
    expect(proofs()).toEqual([]);
  });

  it("B6: утрата claim до вызова",async () => {
    cancel();
    const db = repo();
    const result = await tick(undefined,{...db,claim(now,limit){
      const res = db.claim(now,limit);
      if (res.ok && res.value.length) db.recoverOnStart(now);
      return res;
    }});
    expect(calls).toEqual([]);
    expect(result.summary.errors).toHaveLength(1);
    expect(deliveries()).toMatchObject([{state:route === "L" ? "pending":"unknown"}]);
  });

  it("B6: откат допуска при ошибке записи",async () => {
    cancel();
    k.st.port.run("CREATE TRIGGER reject_issue BEFORE INSERT ON event WHEN NEW.action='stop.issued' BEGIN SELECT RAISE(ABORT,'reject'); END");
    const result = await tick();
    expect(result.summary.errors).toHaveLength(1);
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject([{state:"inflight"}]);
  });

  // T1182: защиты выдачи и подтверждения — по проверке на каждую, ожидания из ADR-0005 §1 п.6а.
  const request = (nodeId = deps.nodeId) => run(tx => requestStop(tx,{...deps,nodeId},"a",{ kind: "internal", step: "test" })).outcome;
  const sweepAll = () => run(tx => sweepStops(tx,deps));
  const refused = [{id:"stop-1",state:"failed",last_error:"stop_binding_stale"}];
  /** Взятая строка и отказ записи транспорта: вызов сделан, строка осталась inflight. */
  async function interruptedCall(onCall: (row: OutboxRow) => void = () => {}) {
    let claimed: OutboxRow | undefined;
    const db = repo();
    await tick(() => onCall(claimed!),{...db,claim(now,limit){
      const res = db.claim(now,limit);
      if (res.ok) claimed = res.value[0] ?? claimed;
      return res;
    },markDone:()=>({ok:false,error:{code:"conflict",message:"отказ"}})});
    return claimed!;
  }
  /** Перезапуск без разбора: L возвращает строку в pending сама, Rm — только после сверки absent_confirmed. */
  function backToPending() {
    recover();
    if (route === "Rm") expect(repo().release("stop-1",{now:10000,nextAt:10000,reconciliation:"absent_confirmed"}).ok).toBe(true);
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"pending"}]);
  }

  it("проекция: назначение больше не живое — поставленная остановка не уходит", async () => {
    request();
    k.st.port.run("UPDATE assignment SET state='superseded'");
    await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject(refused);
  });

  it("§4: история привязки называет другой тред, чем реестр, — выдачи нет", async () => {
    bind("B");
    k.st.port.run("UPDATE remote_dispatch SET thread_id='A'");
    k.st.port.run("UPDATE execution_attempt SET thread_id='A'");
    expect(request()).toBe("unconfirmed");
    await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  it("§4: A→B→A без записи смены — прежняя корреляция A не воскресает", async () => {
    k.st.port.run("DELETE FROM remote_dispatch");
    request();
    const first = (await tick()).rows[0]!;
    for (const thread of ["B","A"]) {
      k.st.port.run("UPDATE execution_attempt SET thread_id=?",[thread]);
      sweepAll();
    }
    expect(proof(first,"A")).toBe("unconfirmed");
    expect(proofs()).toEqual([]);
    await tick();
    expect(calls).toEqual(["A"]);
  });

  it("§6: подтверждённая остановка не уходит повторно, даже если строка вернулась в pending и разбора не было", async () => {
    request();
    await interruptedCall(row => expect(proof(row,"A")).toBe("confirmed"));
    backToPending();
    await tick();
    expect(calls).toEqual(["A"]);
    expect(deliveries()).toMatchObject(refused);
    expect(proofs()).toEqual([{th:"A"}]);
  });

  it("§6: право выдачи даёт только живое взятие — копия прежнего взятия не допускается", () => {
    request();
    const claim = () => {
      const res = repo().claim(10000,1);
      if (!res.ok || !res.value[0]) throw new Error("нет взятой строки");
      return res.value[0];
    };
    const first = claim();
    backToPending();
    const second = claim();
    expect([first.attempts,second.attempts]).toEqual([1,2]);
    expect(() => guardStop(k.uow,first,deps.clock)).toThrow();
    expect(k.rows("SELECT id FROM event WHERE action='stop.issued'")).toEqual([]);
    expect(guardStop(k.uow,second,deps.clock)).toBeUndefined();
  });

  it("проекция: попытка stopped без доказательства — поставленная остановка не уходит", async () => {
    request();
    k.st.port.run("UPDATE execution_attempt SET execution_state='stopped'");
    await tick();
    expect(calls).toEqual([]);
    expect(deliveries()).toMatchObject(refused);
  });

  // Только локальный маршрут: ack участника и ответ прежнего взятия.
  if (route === "L") {
    it("§8: свой узел не подтверждает остановку через ack участника", async () => {
      request();
      const row = (await tick()).rows[0]!;
      expect(run(tx => acknowledgeStop(tx,deps,"node-2",{correlation_id:row.id,attempt_id:"a",assignment_id:"as-t",epoch:0,
        fence_epoch:4,fence_attempt:1,thread_id:"A",status:"idle",outcome:"confirmed"})).outcome).toBe("unconfirmed");
      expect(proofs()).toEqual([]);
      expect(proof(row,"A")).toBe("confirmed");
    });

    it("§8: ответ прежнего взятия не подтверждает остановку после нового вызова", async () => {
      request();
      const first = await interruptedCall();
      recover();
      const second = (await tick()).rows[0]!;
      expect(calls).toEqual(["A","A"]);
      expect(proof(first,"A")).toBe("unconfirmed");
      expect(proofs()).toEqual([]);
      expect(proof(second,"A")).toBe("confirmed");
    });
  }

  it("требование ведёт записавший его узел: чужой узел-источник доставки не создаёт", () => {
    k.st.port.run("UPDATE execution_attempt SET thread_id=NULL,thread_node_id=NULL");
    request();
    k.st.port.run("UPDATE execution_attempt SET thread_id='A',thread_node_id='node-2'");
    expect(request("node-7")).toBe("unconfirmed");
    expect(deliveries()).toEqual([]);
    request();
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"pending"}]);
  });

  it("finish: попытка закончилась сама — разбор снимает поставленную выдачу", async () => {
    request();
    expect(run(tx => acceptResult(tx,deps,{attempt_id:"a",assignment_id:"as-t",epoch:0,fence_epoch:4,fence_attempt:1,
      outcome:"finished",correlation_id:"finish"})).outcome).toBe("accepted");
    sweepAll();
    expect(deliveries()).toMatchObject([{id:"stop-1",state:"cancelled",last_error:"stop_binding_stale"}]);
    await tick();
    expect(calls).toEqual([]);
  });

  it("B3: нет полномочия нового запроса при смене назначения",async () => {
    cancel();
    k.st.port.run("UPDATE task SET current_assignment_id=NULL");
    const before = attempt();
    twice(); await tick();
    expect(calls).toEqual([]);
    expect(attempt()).toEqual(before);
    expect(deliveries()).toMatchObject([{state:"cancelled"}]);
  });
});
