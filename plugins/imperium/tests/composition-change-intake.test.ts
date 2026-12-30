import { rememberChangeAlternatives } from "../src/core/storage/change-alternatives.ts";
import { afterEach, expect, it, vi } from "vitest";
import { watchChangeIntake } from "../src/adapters/bb/pipeline-change-wake.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";
import { adoptMainThread } from "../src/core/orchestration/pipeline/main-thread.ts";
import { changeCursors } from "../src/core/storage/pipeline-change-cursor.ts";
import { readRun, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

afterEach(async () => {
  await unloadWorlds();
  disposeStorageHosts();
});

async function world() {
  const t = await booted();
  seed(t);
  t.storage().uow.run((tx) => saveVersion(tx, { id: "fixture", name: "Проверка", base_version: 0,
    definition: { stages: [{ key: "own", title: "Приёмка", kind: "owner" }], limits: { cards: 10, runHours: 12 } },
  }, { actor: "owner", now: 1 }));
  t.port.run(`INSERT INTO pipeline_run
    (campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES ('c1','fixture',1,'imperium/c1','paused',7,1,1,'seed')`);
  return t;
}

it("принимает изменение панели через RPC один раз и показывает его в заявке", async () => {
  const t = await world();
  const body = t.envelope("change.create", { text: "Добавь Android" }, { scope: { campaign: "c1" } });
  const { command_id, scope, payload, correlation_id } = body;
  const panel = { experimental_caller: { kind: "client" } };
  const submit = () => t.h.rpc["change.create"]!(JSON.parse(JSON.stringify({
    command_id, scope, payload, correlation_id, owner_proof: t.proof(body),
  })), panel);
  const first = await submit();
  expect(first).toMatchObject({ status: "ok", change: { id: command_id, state: "received" } });
  expect(await submit()).toEqual(first);
  expect(readRun(t.port, "c1")).toMatchObject({ state: "paused", seq: 8, rev: 1 });
  const view = await t.h.rpc["view.run"]!({ runId: "c1" }, panel);
  expect(view).toMatchObject({ ok: true, value: { changes: [{
    id: command_id, kind: "proposal", state: "received", decisionId: null,
    impact: { text: "Добавь Android", classification: "proposal", source: { kind: "panel" },
      basis: { contractRevisionId: "contract-1", requirements: null, plan: null } },
  }] } });
  expect(await t.h.rpc["change.create"]!({
    command_id, scope, payload: { text: "Другая фраза" }, correlation_id, owner_proof: t.proof(body),
  }, panel)).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
  expect(t.port.all("SELECT kind, state, decision_id FROM change_request"))
    .toEqual([{ kind: "proposal", state: "received", decision_id: null }]);
});

it("сигнал доставки будит чтение SDK и заявка получает ровно один запрос", async () => {
  const t = await world();
  const { fake } = t.h;
  const thread = await fake.sdk.threads.spawn({
    projectId: "bbp1", title: "Главный", prompt: "Старт", providerId: "codex", model: "test",
    environment: { type: "reuse", environmentId: "env1" },
  });
  t.storage().uow.run((tx) => adoptMainThread(tx, { now: 1 }, "c1", thread.id));
  const types = ["client/turn/requested"] as const;
  const list = vi.fn((threadId: string, afterSeq: number | undefined) => {
    if (threadId !== thread.id || (afterSeq ?? 0) >= 2) return [];
    return JSON.parse(JSON.stringify([{
      threadId, type: types[0], seq: 2, createdAt: 2, id: "ev-2", scope: { kind: "thread" },
      data: { source: "tell", initiator: "user", requestId: "req-2", senderThreadId: null,
        input: [{ type: "text", text: "Добавь Android", mentions: [] }],
        inputGroups: [[{ type: "text", text: "Добавь Android", mentions: [] }]],
        request: { method: "turn/start", params: {} }, target: { kind: "new-turn" } },
    }]));
  });
  t.h.faults.turnRequests = list;
  const announce = async () => {
    fake.controls.queueAsOwner(thread.id, "Лишний текст сигнала");
    await t.h.dispatchQueued(thread.id);
  };
  await announce();
  const rows = () => t.port.all("SELECT kind,state,decision_id FROM change_request");
  await vi.waitFor(() => expect(rows()).toEqual([{ kind: "discussion", state: "received", decision_id: null }]));
  await announce();
  expect(rows()).toHaveLength(1);
  expect(await t.h.rpc["view.run"]!({ runId: "c1" }, { experimental_caller: { kind: "client" } }))
    .toMatchObject({ ok: true, value: { changes: [{ impact: { text: "Добавь Android", classification: "pending" } }] } });
  expect(list.mock.calls[0]).toEqual([thread.id, 0]);
  await vi.waitFor(() => expect(list.mock.calls).toContainEqual([thread.id, 2]));
  const unrelated = fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: null });
  list.mockClear();
  fake.controls.queueAsOwner(unrelated, "Из чужого треда");
  await t.h.dispatchQueued(unrelated);
  await t.imperium.tick();
  expect(list.mock.calls.filter(([, after]) => after !== undefined)).toEqual([]);

});

it("очищает сохраняемый текст и не принимает изменение закрытой заявки", async () => {
  const t = await world();
  const synthetic = "ghp_" + "A1b2C3d4".repeat(5);
  const panel = { experimental_caller: { kind: "client" } };
  const submit = (text: string) => {
    const body = t.envelope("change.create", { text }, { scope: { campaign: "c1" } });
    const { command_id, scope, payload, correlation_id } = body;
    return t.h.rpc["change.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, panel);
  };
  expect(await submit("Ссылка: " + synthetic)).toMatchObject({ status: "ok" });
  expect(t.port.get("SELECT json_extract(impact_json, '$.text') AS text FROM change_request"))
    .toEqual({ text: "Ссылка: [redacted]" });
  t.port.run("UPDATE pipeline_run SET state = 'done' WHERE campaign_id = 'c1'");
  expect(await submit("Новая просьба")).toMatchObject({ status: "rejected", error: { code: "run_state_conflict" } });
  expect(t.port.all("SELECT 1 FROM change_request")).toHaveLength(1);
});

it.each(["apply", "reject"] as const)("смена варианта: %s закрывает форму одним решением", async (optionId) => {
  const t = await world();
  t.port.run(`INSERT INTO product_contract_revision
    (id,campaign_id,rev_no,purpose,scope_json,exclusions_json,acceptance_json,status,created_at,updated_at,created_by)
    VALUES ('contract-1','c1',1,'Архив','{}','[]','[]','accepted',1,1,'seed')`);
  const panel = { experimental_caller: { kind: "client" } };
  const submit = (name: string, payload: object, rev?: number) => {
    const body = t.envelope(name, payload, { scope: { campaign: "c1" }, ...(rev === undefined ? {} : { expected_rev: rev }) });
    return () => t.h.rpc[name]!({
      command_id: body.command_id, scope: body.scope, payload, correlation_id: body.correlation_id,
      ...(rev === undefined ? {} : { expected_rev: rev }), owner_proof: t.proof(body),
    }, panel);
  };
  const created = await submit("change.create", { text: "Общий архив" })() as { change: { id: string } };
  const id = created.change.id;
  const preview = (title: string, expected: string, mark: string) => ({
    v: 1, kind: "requirements", requirements: [{ id: "R1", title, check: "Войти", expected }],
    changes: [], scenarios: [], forecast: { status: "unknown", reason: "no_plan" }, previewHash: mark,
  });
  const result = t.storage().uow.run((tx) => {
    const bundle = rememberChangeAlternatives(tx, {
      now: 2, actor: { kind: "system", id: "pipeline" }, originNodeId: t.nodeId,
      correlationId: "review", newId: () => "open-alt-question",
    }, "c1", id, {
      v: 2, kind: "alternatives", reasonKind: "access", affectedR: ["R1"],
      recommendation: "mine", why: "не раскрываем старые документы",
      alternatives: [
        { id: "mine", label: "Вижу только я", consequence: "Старые документы личные",
          preview: preview("Вижу только я", "Архив скрыт", "a".repeat(64)) },
        { id: "team", label: "Видит вся команда", consequence: "Старые документы доступны команде",
          preview: preview("Видит вся команда", "Видит вся команда", "b".repeat(64)) },
      ],
    });
    tx.run(`UPDATE change_request SET state='awaiting_decision',rev=2,
      impact_json=json_set(impact_json,'$.proposal',json(?)) WHERE id=?`, [JSON.stringify(bundle), id]);
    return bundle;
  });
  if (!result.ok || !result.value) throw new Error("Сравнение не закрепилось");
  const { questionId, previewHash } = result.value;
  const snapshot = await t.h.rpc["view.run"]!({ runId: "c1" }, panel);
  expect(snapshot).toMatchObject({ ok: true, value: { productQuestion: null, changes: [{ impact: { proposal: {
    alternatives: [{ label: "Вижу только я" }, { label: "Видит вся команда" }],
  } } }] } });
  expect(await submit("question.answer", { question_id: questionId, shown_head: "b".repeat(40), selections: ["team"] }, 1)())
    .toMatchObject({ status: "rejected" });
  expect(await submit("change.decide", { id, previewHash, optionId: "apply" }, 2)()).toMatchObject({ status: "rejected" });
  const apply = submit("change.decide", { id, previewHash, optionId, ...(optionId === "apply" ? { alternativeId: "team" } : {}) }, 2);
  expect(await apply()).toMatchObject({ status: "ok" });
  expect(await apply()).toMatchObject({ status: "ok" });
  expect(t.port.all("SELECT status FROM question")).toEqual([{ status: "answered" }]);
  expect(t.port.all("SELECT kind FROM decision WHERE kind IN ('change_apply', 'change_reject', 'question.answer')"))
    .toEqual([{ kind: optionId === "apply" ? "change_apply" : "change_reject" }]);
  expect(t.port.all("SELECT rev_no, status, acceptance_json FROM product_contract_revision ORDER BY rev_no"))
    .toEqual(optionId === "reject" ? [{ rev_no: 1, status: "accepted", acceptance_json: "[]" }] : [
      { rev_no: 1, status: "superseded", acceptance_json: "[]" },
      { rev_no: 2, status: "accepted", acceptance_json: '["R1: Войти → Видит вся команда"]' },
    ]);
});

it("повторяет чтение главного на такте без нового события и выдерживает нарастающую паузу", async () => {
  const w = forecastWorld(10);
  const controller = new AbortController();
  let time = 10;
  const list = vi.fn(async () => {
    if (list.mock.calls.length < 3) throw new Error("Сбой чтения");
    return [{ threadId: "main", seq: 1, createdAt: 10, type: "client/turn/requested", data: {
      source: "tell", initiator: "user", requestId: "первое", senderThreadId: null, input: [{ type: "text", text: "Добавь Android" }],
    } }];
  });
  const watch = watchChangeIntake({
    storage: { uow: w.uow }, nodeId: "node", clock: { now: () => time }, reconciled: () => true,
    bb: { events: { on: () => undefined }, realtime: { publish: () => undefined }, sdk: { threads: { events: { list } } } },
  } as unknown as TransportsContext, controller.signal, () => undefined);
  try {
    expect(w.uow.run(tx => adoptMainThread(tx, { now: 10 }, "c1", "main")).ok).toBe(true);
    watch();
    await vi.waitFor(() => expect(changeCursors(w.st.port, "c1")[0]?.retryAt).toBe(5_010));
    watch();
    expect(list).toHaveBeenCalledTimes(1);
    time = 5_010;
    watch();
    await vi.waitFor(() => expect(changeCursors(w.st.port, "c1")[0]?.retryAt).toBe(15_010));
    time = 10_010;
    watch();
    expect(list).toHaveBeenCalledTimes(2);
    time = 15_010;
    watch();
    await vi.waitFor(() => expect(w.st.port.all("SELECT kind,state FROM change_request"))
      .toEqual([{ kind: "discussion", state: "received" }]));
  } finally { controller.abort(); w.st.close(); }
});
