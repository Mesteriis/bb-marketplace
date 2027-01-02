// P3C-06 (D425, D724, D805): подключённые пары, отложенные пары и ожидаемая ревизия на входе. Перечни ниже набраны из
// `plans/s1-live.md` и карточки, а не выведены из проверяемых литералов.
import { describe, expect, it } from "vitest";
import {
  AWAITING_READS, AWAITING_S1, AUXILIARY, CONNECTED, DEFERRED, REVISION_AT_ENTRY,
} from "./connected.ts";
import { EXPOSURE, isExposed, PENDING_OPERATIONS, toolOperations, type CatalogOperation } from "./exposure.ts";
import { parseRpcCall, type TransportIds } from "./rpc-schemas.ts";
import { parseToolCall } from "./tool-schemas.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";

const words = (text: string) => text.trim().split(/\s+/);
const sorted = (list: readonly string[]) => [...list].sort();
const CHANNELS = ["rpc", "cli", "tool"] as const;

/** «Закрытый перечень регистрации S1»: 22 пары панели. */
const S1_RPC = words(`task.create task.assign task.transition view.filter view.history project.bind campaign.create role.create
  profile.create profile.edit profile.publish team.limits.set launch.settings.set criteria.modify attempt.start effects.release
  check.run review.verify task.accept node.admit_local freeze_new request_stop`);
const LAUNCH_RPC = ["launch.unfreeze"];
const INTRODUCTION_RPC = ["project.introduce", "project.scheme.compose"];
/** T1552 (D1184): ежедневные кнопки окна сверх перечня S1. */
const DAILY_RPC = words(`review.reject task.update task.cancel task.archive project.unbind profile.archive`);
/** К8 (T1575): управление заявкой конвейера. */
const PIPELINE_RPC = words(`pipeline.run.create pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete pipeline.run.delete.selected change.create change.analyze change.decide question.answer`);
/** К10 (T1575): конвейеры владельца. */
const PIPELINE_DEF_RPC = words(`pipeline.create pipeline.save pipeline.copy pipeline.archive`);
const S1_READS = words(`owner.session.context owner.confirm.read owner.confirm.set view.workspace view.task view.attempt_observation view.journal
  view.diagnostics view.attention view.team view.roster_options view.agents view.roles view.models projects.list projects.candidates projects.inventory projects.ideas`);
const MAP_RPC = ["projects.map", "projects.map.delete", "projects.map.settings", "projects.code_graph", "projects.scheme", "view.project.passport", "project.passport.set", "view.project.rules", "project.rule.save"];
/** Чтения доски и её диалогов (P4-04b, P4-05b): сверх перечня приёмки 06-1. */
const BACKUP_RPC = words(`backup.list backup.make backup.restore`);
const TRANSFER_RPC = words(`export.list export.make import.begin import.chunk import.preview import.apply import.list import.read import.delete request.delete.preview request.delete.apply`);
const BOARD_READS = words(`view.board view.create_targets view.assign_options`);
/** Чтение кнопки «Запустить» (T1529). */
const STEP_READS = words(`view.launch_gate`);
/** Чтения заявок конвейера (К8, T1575). */
const PIPELINE_READS = words(`view.runs view.run view.live_shot view.forecasts view.changes view.pipelines view.pipeline view.cards view.groups view.card_interactions pipeline.run.answer_interaction`);

describe("подключённые пары приёмки 06-1", () => {
  it("панель: подключённые и ждущие обработчика вместе — ровно 22 пары среза, общих нет", () => {
    const awaiting = Object.keys(AWAITING_S1);
    expect(S1_RPC).toHaveLength(22);
    expect(sorted([...CONNECTED.rpc, ...awaiting])).toEqual(sorted([...S1_RPC, ...LAUNCH_RPC, ...INTRODUCTION_RPC, ...DAILY_RPC, ...PIPELINE_RPC, ...PIPELINE_DEF_RPC, "role.resources.set", "role.save", "role.copy", "profile.validate", "profile.trial"]));
    expect(awaiting.filter((name) => (CONNECTED.rpc as readonly string[]).includes(name))).toEqual([]);
  });

  it("инструменты — ровно три, в каталоге CLI только пауза заявки", () => {
    expect([...CONNECTED.tool]).toEqual(["task.transition", "result.report", "review.verify"]);
    expect([...CONNECTED.cli]).toEqual(["pipeline.run.pause"]);
  });

  it("подключённая пара названа таблицей экспозиции и имеет обработчик; ждущая — без обработчика", () => {
    for (const channel of CHANNELS) {
      for (const name of CONNECTED[channel] as readonly CatalogOperation[]) {
        expect([name, channel, EXPOSURE[name].includes(channel), Object.hasOwn(PENDING_OPERATIONS, name)]).toEqual([name, channel, true, false]);
      }
    }
    for (const name of Object.keys(AWAITING_S1)) expect([name, Object.hasOwn(PENDING_OPERATIONS, name) || !Object.hasOwn(EXPOSURE, name)]).toEqual([name, true]);
  });

  it("у каждой ждущей пары и чтения названа карточка-владелец", () => {
    for (const card of [...Object.values(AWAITING_S1), ...Object.values(AWAITING_READS)]) expect(card).toMatch(/^P\d/);
  });

  it("вспомогательные RPC: подключённые и ждущие функции, включая запросы и ответы карточки", () => {
    expect(sorted([...AUXILIARY, ...Object.keys(AWAITING_READS)])).toEqual(sorted([...S1_READS, ...BOARD_READS, ...STEP_READS, ...PIPELINE_READS, ...BACKUP_RPC, ...TRANSFER_RPC, ...MAP_RPC, "view.role_resources", "view.profile_trial"]));
    expect(AUXILIARY).toHaveLength(58);
    expect(Object.keys(AWAITING_READS)).toHaveLength(0);
  });

  it("приёмка 06-1: неподключённых пар и чтений не осталось", () => {
    expect([AWAITING_S1, AWAITING_READS]).toEqual([{}, {}]);
  });
});

describe("полнота по парам: у операции нет обработчика, пара подключена либо отложена", () => {
  const withHandler = (Object.keys(EXPOSURE) as CatalogOperation[]).filter((name) => !Object.hasOwn(PENDING_OPERATIONS, name));
  const pairs = (channel: (typeof CHANNELS)[number]) => withHandler.filter((name) => EXPOSURE[name].includes(channel));

  it.each(CHANNELS)("%s: каждая пара ровно в одном состоянии, лишних записей нет", (channel) => {
    const connected = CONNECTED[channel] as readonly string[];
    const deferred = Object.keys(DEFERRED[channel]);
    expect(sorted([...connected, ...deferred])).toEqual(sorted(pairs(channel)));
    expect(deferred.filter((name) => connected.includes(name))).toEqual([]);
  });

  it("у отложенной пары названы карточка и условие", () => {
    for (const channel of CHANNELS) {
      for (const [name, { card, after }] of Object.entries(DEFERRED[channel] as Record<string, { card: string; after: string }>)) {
        expect([name, /^P\d/.test(card), after !== ""]).toEqual([name, true, true]);
      }
    }
  });

  it("пары группы (а′) ждут P3D-05d, инструменты — за P3B-11", () => {
    expect(DEFERRED.tool).toMatchObject({ "task.cancel": { card: "P3B-11", after: "P3D-05d" }, "task.archive": { card: "P3B-11" } });
    // T1552 (D1184): отмену из окна подключили — окно само сначала добивается остановки.
    expect(Object.keys(DEFERRED.rpc)).not.toContain("task.cancel");
  });
});

describe("пара вне литерала не достигается", () => {
  it.each([
    ["result.report", "rpc"], ["view.filter", "tool"], ["view.filter", "cli"], ["task.update", "tool"], ["task.cancel", "tool"],
    ["freeze_new", "tool"], ["launch.unfreeze", "tool"], ["launch.unfreeze", "cli"], ["request_stop", "cli"], ["campaign.pause", "cli"], ["task.create", "tool"], ["change.create", "tool"], ["project.introduce", "tool"], ["project.introduce", "cli"],
  ] as const)("%s через %s — закрыта", (name, channel) => {
    expect(isExposed(name, channel)).toBe(false);
  });

  it("через CLI не открыта ни одна операция", () => {
    expect((Object.keys(EXPOSURE) as string[]).filter((name) => isExposed(name, "cli"))).toEqual(["pipeline.run.pause"]);
  });

  it("ревизия со всеми действиями словаря получает инструментами ровно три операции", () => {
    expect(sorted(toolOperations(PERMISSION_ACTIONS))).toEqual(["result.report", "review.verify", "task.transition"]);
  });
});

describe("ожидаемая ревизия на входе (D805, D812)", () => {
  const REQUIRED = words("task.assign task.transition project.bind profile.edit profile.publish profile.archive criteria.modify check.run attempt.start review.verify task.accept request_stop review.reject task.update task.cancel task.archive project.unbind pipeline.run.start pipeline.run.pause pipeline.run.resume pipeline.run.stop pipeline.run.accept pipeline.run.choose pipeline.run.return pipeline.run.repeat pipeline.run.update pipeline.run.delete change.analyze change.decide question.answer");
  const FORBIDDEN = words("task.create campaign.create role.create role.resources.set role.save role.copy profile.create profile.validate profile.trial team.limits.set launch.settings.set node.admit_local effects.release freeze_new launch.unfreeze pipeline.run.create pipeline.run.delete.selected pipeline.create pipeline.save pipeline.copy pipeline.archive change.create project.scheme.compose");
  const NONE = words("view.filter view.history result.report project.introduce");

  it("три перечня — по карточке; вместе это 57 операций среза", () => {
    expect(sorted(REVISION_AT_ENTRY.required)).toEqual(sorted(REQUIRED));
    expect(sorted(REVISION_AT_ENTRY.forbidden)).toEqual(sorted(FORBIDDEN));
    expect(sorted(REVISION_AT_ENTRY.none)).toEqual(sorted(NONE));
    const operations = [...new Set([...S1_RPC, ...LAUNCH_RPC, ...INTRODUCTION_RPC, ...DAILY_RPC, ...PIPELINE_RPC, ...PIPELINE_DEF_RPC, "role.resources.set", "role.save", "role.copy", "profile.validate", "profile.trial", ...CONNECTED.tool])];
    expect(operations).toHaveLength(57);
    expect(sorted([...REQUIRED, ...FORBIDDEN, ...NONE])).toEqual(sorted(operations));
  });

  let ids = 0;
  const IDS: TransportIds = { now: () => 500, newCommandId: () => `01930000-0000-7000-a000-${String(++ids).padStart(12, "0")}` };
  const call = (payload: unknown, expected_rev?: number) => ({
    command_id: "01930000-0000-7000-9000-000000000001", scope: { task: "t1" }, payload, ...(expected_rev === undefined ? {} : { expected_rev }),
  });
  const BODIES: Readonly<Record<string, unknown>> = {
    "change.analyze": { id: "change" },
    "change.decide": { id: "change", previewHash: "a".repeat(64), optionId: "apply" },
    "task.assign": { profile_revision_id: "r1", assignee_node_id: "n1" }, "task.transition": { to: "review" },
    "project.bind": { new_project_name: "web", node_id: "n1", bb_project_id: "bb-web" }, "request_stop": { attempt_id: "a1" },
    "attempt.start": {}, "check.run": {}, "review.verify": { result: "pass" }, "task.accept": {}, "criteria.modify": { change: "add", text: "т", check: { path: "a.txt", expect: { kind: "exists" } } },
    "profile.edit": { profile_id: "p1", tools: [] }, "profile.publish": { profile_id: "p1", revision_id: "r1" },
    "profile.archive": { profile_id: "p1", archived: false },
    "review.reject": {}, "task.update": { title: "т" }, "task.cancel": {}, "task.archive": {}, "project.unbind": { binding_id: "b1" },
    "pipeline.run.start": {}, "pipeline.run.pause": {}, "pipeline.run.resume": {}, "pipeline.run.stop": {}, "pipeline.run.accept": { merge: true },
    "pipeline.run.choose": { choice: "decline", note: "Причина", shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    "pipeline.run.return": { stage_key: "dev-build", note: "т" }, "pipeline.run.repeat": { stage_key: "dev-build" },
    "question.answer": { question_id: "q", shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", selections: ["team"] },
    "pipeline.run.update": { title: "т" }, "pipeline.run.delete": {},
  };

  it.each(Object.keys(BODIES))("%s без ревизии — invalid_payload с полем expected_rev; с ревизией — конверт", (name) => {
    expect(parseRpcCall(name, call(BODIES[name]), IDS)).toEqual({
      ok: false, error: { code: "invalid_payload", i18n_key: "error.invalid_payload", params: { field: "expected_rev" }, retryable: false },
    });
    expect(parseRpcCall(name, call(BODIES[name], 0), IDS)).toMatchObject({ ok: true, envelope: { expected_rev: 0 } });
  });

  it("каждая подключённая операция из перечня «обязательна» проверена выше", () => {
    expect(sorted(Object.keys(BODIES))).toEqual(sorted(CONNECTED.rpc.filter((name) => REQUIRED.includes(name))));
  });

  it("архив профиля принимает булево состояние и отклоняет его отсутствие и строки", () => {
    const archive = (payload: unknown) => parseRpcCall("profile.archive", { ...call(payload, 2), scope: {} }, IDS);
    expect(archive({ profile_id: "p1", archived: true })).toMatchObject({ ok: true, envelope: { payload: { profile_id: "p1", archived: true } } });
    expect(archive({ profile_id: "p1" })).toMatchObject({ ok: false, error: { code: "invalid_input", params: { field: "payload.archived" } } });
    expect(archive({ profile_id: "p1", archived: "false" })).toMatchObject({ ok: false, error: { code: "invalid_input", params: { field: "payload.archived" } } });
  });

  it("у инструмента task.transition ревизия допустима, но не обязательна", () => {
    expect(parseToolCall("task.transition", { scope: { task: "t1" }, payload: { to: "review" } }, IDS).ok).toBe(true);
    expect(parseToolCall("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, expected_rev: 3 }, IDS))
      .toMatchObject({ ok: true, envelope: { expected_rev: 3 } });
  });

  it("негодное тело называется раньше отсутствия ревизии", () => {
    expect(parseRpcCall("task.assign", call({ assignee_node_id: "n1" }), IDS))
      .toMatchObject({ ok: false, error: { code: "invalid_input", params: { field: "payload.profile_revision_id" } } });
  });
});
