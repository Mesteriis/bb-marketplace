// P6A-12: поручение приёмщику (D384, D425 п. 6). Запись в `authority_json` сама ничего не доказывает.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agent, createOpsKit, OWNER, type Kit } from "../../../tests/support/ops-kit.ts";
import { createLayersKit, layersPort, publishedRevision, seat, seedProfile, seedRevision } from "../../../tests/support/profile-kit.ts";
import type { GuardRequest } from "./execute.ts";
import { evaluateLayers } from "./permissions/effective.ts";

let k: Kit;
afterEach(() => k?.close());

const FULL = { project: "p1", campaign: "c1" } as const;
const INQUISITION = ["task.view", "history.view", "journal.view", "review.verify", "acceptance.record", "task.estimate.set"];

/** Приёмщик: профиль Инквизиции; задача проверки `t9`, проверяемые `t2` и `t3`. */
function arrange() {
  k = createLayersKit();
  k.seedTask("t3");
  k.seedTask("t9");
  seedProfile(k.st.port, "prof-inq", "reviewer");
  seedRevision(k.st.port, publishedRevision("rev-inq", "prof-inq", INQUISITION));
}

const assign = (authority: unknown, over: { actor?: typeof OWNER; task?: string; command_id?: string } = {}) => k.execute("task.assign", {
  actor: over.actor ?? OWNER, scope: { ...FULL, task: over.task ?? "t9" }, ...(over.command_id === undefined ? {} : { command_id: over.command_id }),
  payload: { profile_revision_id: "rev-inq", assignee_node_id: "node-2", authority },
});
const assignments = () => k.row<{ n: number }>("SELECT count(*) AS n FROM assignment")!.n;
const events = () => k.row<{ n: number }>("SELECT count(*) AS n FROM event")!.n;
const authorityOf = (id: string) => k.row<{ authority_json: string }>("SELECT authority_json FROM assignment WHERE id = ?", [id])!.authority_json;
const setAuthority = (id: string, value: string) => void k.st.port.run("UPDATE assignment SET authority_json = ? WHERE id = ?", [value, id]);

/** Попытка проверки по назначению: задача `t9`, тред приёмщика. */
function start(assignment: string, attempt = "att-inq") {
  k.st.port.run("UPDATE assignment SET state = 'active' WHERE id = ?", [assignment]);
  k.seedAttempt("t9", attempt, "running", { assignment, no: k.row<{ n: number }>("SELECT count(*) AS n FROM execution_attempt WHERE task_id = 't9'")!.n + 1 });
}

/** Что слой задачи даёт приёмщику этой попытки на задачах `t2` и `t3`. */
function targets(attempt = "att-inq") {
  const request = {
    action: "review.verify", name: "review.verify", actor: { kind: "agent", id: "inq", via: "tool", assurance: "A1attested" }, scope: {}, now: 1,
    reader: k.st.port, attemptId: attempt,
    facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: attempt, taskId: "t9", profileRevisionId: "rev-inq" } },
  } satisfies GuardRequest;
  const { layers } = layersPort()(request)!;
  return ["review.verify", "acceptance.record"].flatMap((action) => ["t2", "t3"].map((task) => {
    const decision = evaluateLayers(layers, action as "review.verify", { ...FULL, task }, 1);
    return decision.allowed ? `${action}:${task}` : decision.layer;
  }));
}
const ONLY_T2 = ["review.verify:t2", "task", "acceptance.record:t2", "task"];
const NONE = ["task", "task", "task", "task"];

/** Выданное командой владельца поручение на `t2` и начатая попытка проверки. */
function granted(list: readonly string[] = ["t2"]) {
  arrange();
  const result = assign({ review_tasks: list }, { command_id: "01930000-0000-7000-8000-00000000c001" });
  expect(result.status).toBe("ok");
  const id = result.entity_refs![1]!.id;
  start(id);
  return id;
}

describe("запись поручения", () => {
  it("в назначении перечень и команда выдачи, в событии команды — перечень в порядке тела", () => {
    arrange();
    const result = assign({ review_tasks: ["t3", "t2"] }, { command_id: "01930000-0000-7000-8000-00000000c001" });
    const id = result.entity_refs![1]!.id;
    expect(JSON.parse(authorityOf(id))).toEqual({ review_tasks: ["t3", "t2"], granted_by_command: "01930000-0000-7000-8000-00000000c001" });
    const event = k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE id = ?", [result.event_id!])!;
    expect(JSON.parse(event.payload_json)).toMatchObject({ assignment_id: id, review_tasks: ["t3", "t2"] });
  });

  it("назначение без поручения: пустое тело полномочий, перечня в событии нет", () => {
    arrange();
    const result = assign({});
    expect(authorityOf(result.entity_refs![1]!.id)).toBe("{}");
    const event = k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE id = ?", [result.event_id!])!;
    expect(JSON.parse(event.payload_json)).not.toHaveProperty("review_tasks");
  });

  it.each([
    ["несуществующая задача", { review_tasks: ["t2", "nope"] }],
    ["задача другой кампании", { review_tasks: ["foreign"] }],
    ["задача другого проекта той же кампании", { review_tasks: ["elsewhere"] }],
    ["ключ scope", { scope: {} }],
    ["ключ команды выдачи в теле", { review_tasks: ["t2"], granted_by_command: "c" }],
    ["пустой перечень", { review_tasks: [] }],
    ["повтор", { review_tasks: ["t2", "t2"] }],
    ["не строки", { review_tasks: [2] }],
    ["пустая строка", { review_tasks: [""] }],
  ])("%s — invalid_payload, назначений и событий не прибавилось", (_name, authority) => {
    arrange();
    k.seedCampaign("c2");
    k.seedTask("foreign", { campaign_id: "c2" });
    k.seedTask("elsewhere", { project_id: "p2" });
    const before = [assignments(), events()];
    expect(assign(authority)).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect([assignments(), events()]).toEqual(before);
  });

  it("агент с основанием «попытка»: назначает без поручения, с поручением — отказ и при праве task.assign", () => {
    arrange();
    const actor = seat(k, "staff", { task: "t1", actions: ["task.assign"] });
    const before = [assignments(), events()];
    expect(assign({ review_tasks: ["t2"] }, { actor, task: "t9" })).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted" } } });
    expect([assignments(), events()]).toEqual(before);
    expect(assign({}, { actor, task: "t9" }).status).toBe("ok");
  });

  it("назначающий без права task.assign на названную задачу поручить её не может", () => {
    const layers = layersPort();
    k = createOpsKit({
      layers: (request) => {
        const profile = layers(request)!;
        return { ...profile, layers: { ...profile.layers, role: { allow: "all", deny: [{ action: "task.assign", scope: { task: "t2" } }] } } };
      },
    });
    k.seedCampaign("c1");
    for (const id of ["t2", "t3", "t9"]) k.seedTask(id);
    // Явный запрет действует и там, где команда задачу не назвала, поэтому первичная проверка называет свою.
    expect(assign({ review_tasks: ["t3"] }).status).toBe("ok");
    k.st.port.run("UPDATE assignment SET state = 'withdrawn'");
    const before = assignments();
    expect(assign({ review_tasks: ["t3", "t2"] })).toMatchObject({ status: "rejected", error: { code: "scope_mismatch" } });
    expect(assignments()).toBe(before);
  });

  it("обработчик, не сообщивший факт перечня, откатывается целиком", async () => {
    vi.resetModules();
    vi.doMock("./ops/task.ts", async (actual) => {
      const real = await actual<typeof import("./ops/task.ts")>();
      return { ...real, taskAssign: (deps: Parameters<typeof real.taskAssign>[0]) => real.taskAssign(deps, () => undefined) };
    });
    try {
      const kit = (await import("../../../tests/support/ops-kit.ts")).createOpsKit();
      kit.seedCampaign("c1");
      kit.seedTask("t9");
      kit.seedTask("t2");
      const result = kit.execute("task.assign", { scope: { ...FULL, task: "t9" }, payload: { profile_revision_id: "r", assignee_node_id: "node-2", authority: { review_tasks: ["t2"] } } });
      expect(result).toMatchObject({ status: "rejected", error: { code: "internal_error" } });
      expect(kit.row("SELECT count(*) AS n FROM assignment")).toEqual({ n: 0 });
      expect(kit.row("SELECT count(*) AS n FROM event")).toEqual({ n: 0 });
      kit.close();
    } finally {
      vi.doUnmock("./ops/task.ts");
      vi.resetModules();
    }
  });
});

describe("чтение поручения — только доказанное", () => {
  it("выданное командой даёт ровно названные задачи", () => {
    granted();
    expect(targets()).toEqual(ONLY_T2);
  });

  const stored = (id: string) => JSON.parse(authorityOf(id)) as { review_tasks: string[]; granted_by_command: string };

  it.each([
    ["старое поручение без команды выдачи", (id: string) => setAuthority(id, JSON.stringify({ review_tasks: ["t2"] }))],
    ["команды выдачи нет", (id: string) => setAuthority(id, JSON.stringify({ ...stored(id), granted_by_command: "01930000-0000-7000-8000-00000000dead" }))],
    ["команда с иным именем", () => void k.st.port.run("UPDATE command_log SET name = 'task.update' WHERE command_id = '01930000-0000-7000-8000-00000000c001'")],
    ["команда назначения другой задачи", (id: string) => {
      const other = assign({ review_tasks: ["t2"] }, { task: "t1", command_id: "01930000-0000-7000-8000-00000000c002" });
      expect(other.status).toBe("ok");
      setAuthority(id, JSON.stringify({ review_tasks: ["t2"], granted_by_command: "01930000-0000-7000-8000-00000000c002" }));
    }],
    ["команда с исходом отказа", (id: string) => {
      expect(assign({ review_tasks: ["t2"] }, { task: "t1", command_id: "01930000-0000-7000-8000-00000000c003" }).status).toBe("ok");
      const refused = assign({ review_tasks: ["nope"] }, { task: "t3", command_id: "01930000-0000-7000-8000-00000000c004" });
      expect(refused.status).toBe("rejected");
      expect(k.row("SELECT count(*) AS n FROM command_log WHERE command_id = '01930000-0000-7000-8000-00000000c004'")).toEqual({ n: 1 });
      setAuthority(id, JSON.stringify({ review_tasks: ["t2"], granted_by_command: "01930000-0000-7000-8000-00000000c004" }));
    }],
    ["исход команды не ok при том же событии", () => void k.st.port.run("UPDATE command_log SET outcome_json = json_set(outcome_json, '$.result.status', 'rejected') WHERE command_id = '01930000-0000-7000-8000-00000000c001'")],
    ["запись команды повреждена", () => void k.st.port.run("UPDATE command_log SET outcome_json = 'не JSON' WHERE command_id = '01930000-0000-7000-8000-00000000c001'")],
    ["перечень в строке расширен", (id: string) => setAuthority(id, JSON.stringify({ ...stored(id), review_tasks: ["t2", "t3"] }))],
    ["названная задача перенесена в другую кампанию", () => {
      k.seedCampaign("c2");
      k.st.port.run("UPDATE task SET campaign_id = 'c2' WHERE id = 't2'");
    }],
    ["в строке лишний ключ", (id: string) => setAuthority(id, JSON.stringify({ ...stored(id), scope: "all" }))],
    ["не JSON", (id: string) => setAuthority(id, "не JSON")],
    ["JSON не объект", (id: string) => setAuthority(id, "null")],
  ])("%s — ни одной цели", (_name, spoil) => {
    const id = granted();
    spoil(id);
    expect(targets()).toEqual(NONE);
  });

  it("порядок перечня в строке иной, чем в событии, — ни одной цели", () => {
    const id = granted(["t2", "t3"]);
    expect(targets()).toEqual(["review.verify:t2", "review.verify:t3", "acceptance.record:t2", "acceptance.record:t3"]);
    setAuthority(id, JSON.stringify({ ...stored(id), review_tasks: ["t3", "t2"] }));
    expect(targets()).toEqual(NONE);
  });

  it("подмножество выданного перечня не проходит: в строке одна задача из двух", () => {
    const id = granted(["t2", "t3"]);
    setAuthority(id, JSON.stringify({ ...stored(id), review_tasks: ["t2"] }));
    expect(targets()).toEqual(NONE);
  });

  it("событие с иным действием поручения не доказывает, даже с теми же данными", () => {
    granted();
    // Журнал только дописывается: подставное событие повторяет данные выдачи, а исход команды указывает на него.
    k.st.port.run(
      `INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, payload_json, created_at, updated_at, created_by)
         SELECT 'ev-other', origin_node_id, origin_seq + 1000, source_ts, received_ts, confidence, 'task.update', result, payload_json, created_at, updated_at, created_by
         FROM event WHERE action = 'task.assign'`,
    );
    k.st.port.run("UPDATE command_log SET outcome_json = json_set(outcome_json, '$.result.event_id', 'ev-other') WHERE command_id = '01930000-0000-7000-8000-00000000c001'");
    expect(targets()).toEqual(NONE);
  });

  it("новое назначение без перечня прежнего поручения не наследует", () => {
    const id = granted();
    k.st.port.run("UPDATE assignment SET state = 'withdrawn' WHERE id = ?", [id]);
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'att-inq'");
    const next = assign({});
    start(next.entity_refs![1]!.id, "att-inq-2");
    expect(targets("att-inq-2")).toEqual(NONE);
  });

  it("приёмка до P7-06b (D410): перевод в accepted приёмщику с поручением не открыт — слой роли, задача в review", () => {
    granted();
    k.st.port.run("UPDATE task SET phase = 'review' WHERE id = 't2'");
    const actor = agent("inq");
    k.seat(actor);
    const result = k.execute("task.transition", { actor, scope: { ...FULL, task: "t2" }, payload: { to: "accepted" } });
    expect(result).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(k.row("SELECT phase FROM task WHERE id = 't2'")).toEqual({ phase: "review" });
  });
});
