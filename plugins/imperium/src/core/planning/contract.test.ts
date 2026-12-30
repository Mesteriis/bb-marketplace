// P5-03: черновик и принятие исходного контракта. Номера в названиях — строки таблицы исходов и проверки карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { acceptContract, draftContract, type Caller } from "./contract.ts";
import { withdrawRequirement } from "./decisions.ts";
import { addRequirement } from "./requirements.ts";

let kit: Kit;
let events = 0;

const DRAFT = {
  purpose: "Пульт", scenarios: ["Старт"], configurations: [] as string[], delivery: "BB", authority: "чтение",
  exclusions: [] as string[], acceptance: ["Открывается"],
};

const caller = (expectedRev: number, campaignId = "c1"): Caller => ({
  campaignId, expectedRev, now: 100, actor: { kind: "user", id: "owner" },
  event: { id: `e${++events}`, originNodeId: "node-1", correlationId: "r" },
});
const unit = <T>(fn: (tx: Tx) => T) => kit.uow.run(fn);
function ok<T>(fn: (tx: Tx) => T): T {
  const run = unit(fn);
  if (!run.ok) throw new Error(run.error.code);
  return run.value;
}

const draft = (rev: number, id = "r1", input: unknown = DRAFT, campaign = "c1") =>
  (tx: Tx) => draftContract(tx, caller(rev, campaign), { id }, input);
const accept = (rev: number, input: unknown = { draft_id: "r1", basis: "Проверено" }, ids = { decisionId: "d1", planRevisionId: "p1" }) =>
  (tx: Tx) => acceptContract(tx, caller(rev), ids, input);

const TABLES = ["campaign", "product_contract_revision", "requirement", "decision", "plan_revision", "change_request", "event"];
const snapshot = () => Object.fromEntries(TABLES.map((table) => [table, kit.rows(`SELECT * FROM ${table} ORDER BY 1`)]));

/** Отказ — значение перехода, строк и событий +0, ревизия прежняя: сверяется содержимое таблиц. */
function refused(fn: (tx: Tx) => unknown, code: string) {
  const before = snapshot();
  expect(unit(fn)).toEqual({ ok: true, value: { ok: false, code } });
  expect(snapshot()).toEqual(before);
}
function conflicted(fn: (tx: Tx) => unknown) {
  const before = snapshot();
  expect(unit(fn)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(snapshot()).toEqual(before);
}

const campaign = () => kit.row("SELECT state, contract_rev_id, rev FROM campaign WHERE id = 'c1'");
const setCampaign = (column: string, value: string | number | null) => kit.st.port.run(`UPDATE campaign SET ${column} = ? WHERE id = 'c1'`, [value]);
const revisionRow = (id: string, revNo: number, status: string, campaignId = "c1") => kit.st.port.run(
  "INSERT INTO product_contract_revision (id, campaign_id, rev_no, purpose, scope_json, status, created_at, updated_at, created_by) VALUES (?, ?, ?, 'x', '{}', ?, 1, 1, 'seed')",
  [id, campaignId, revNo, status]);
const changeRequest = (id: string, campaignId = "c1") => kit.st.port.run(
  "INSERT INTO change_request (id, campaign_id, kind, state, created_at, updated_at, created_by) VALUES (?, ?, 'proposal', 'received', 1, 1, 'seed')",
  [id, campaignId]);

beforeEach(() => {
  kit = createOpsKit();
  kit.seedCampaign("c1");
  kit.seedCampaign("c2");
  setCampaign("rev", 5);
});
afterEach(() => kit.close());

describe("(1) сквозной литерал: строки 8 и 13", () => {
  it("черновик при ревизии 5: r1, draft, номер 1, предыдущей нет, campaign.rev = 6", () => {
    expect(ok(draft(5))).toEqual({ ok: true, value: { revisionId: "r1", revNo: 1, previousId: null, campaignRev: 6 } });
    expect(campaign()).toEqual({ state: "active", contract_rev_id: null, rev: 6 });
    const row = kit.row("SELECT * FROM product_contract_revision")!;
    expect(row).toMatchObject({ id: "r1", campaign_id: "c1", rev_no: 1, purpose: "Пульт", status: "draft", accepted_by_decision_id: null, created_by: "owner", created_at: 100 });
    expect(JSON.parse(row.scope_json as string)).toEqual({
      v: 1, scenarios: ["Старт"], configurations: [], delivery: "BB", authority: "чтение", change_request_id: null,
    });
    expect(JSON.parse(row.exclusions_json as string)).toEqual([]);
    expect(JSON.parse(row.acceptance_json as string)).toEqual(["Открывается"]);
    expect(kit.rows("SELECT action, result, payload_json, entity_refs_json FROM event")).toEqual([{
      action: "contract.drafted", result: "ok",
      payload_json: '{"previous_id":null,"rev_no":1,"revision_id":"r1"}',
      entity_refs_json: '[{"id":"c1","rev":6,"type":"campaign"},{"id":"r1","rev":1,"type":"product_contract_revision"}]',
    }]);
  });

  it("принятие при ревизии 6: accepted, решение d1, campaign.contract_rev_id = r1, rev 7, план №1", () => {
    ok(draft(5));
    expect(ok(accept(6))).toEqual({
      ok: true, value: { revisionId: "r1", decisionId: "d1", planRevisionId: "p1", planRevNo: 1, previousPlanRevisionId: null, campaignRev: 7 },
    });
    expect(campaign()).toEqual({ state: "active", contract_rev_id: "r1", rev: 7 });
    const contract = kit.row("SELECT status, accepted_by_decision_id, scope_json FROM product_contract_revision")!;
    expect(contract).toMatchObject({ status: "accepted", accepted_by_decision_id: "d1" });
    expect(JSON.parse(contract.scope_json as string)).toMatchObject({ v: 1, scenarios: ["Старт"], requirements: [] });
    expect(kit.rows("SELECT id, campaign_id, kind, subject_json, basis, authorized_by, affected_json, decided_at FROM decision")).toEqual([{
      id: "d1", campaign_id: "c1", kind: "contract_accept", subject_json: '{"draft_id":"r1"}', basis: "Проверено",
      authorized_by: "user", affected_json: '["r1"]', decided_at: 100,
    }]);
    const plan = kit.row("SELECT id, campaign_id, rev_no, change_request_id, diff_json FROM plan_revision")!;
    expect(plan).toMatchObject({ id: "p1", campaign_id: "c1", rev_no: 1, change_request_id: null });
    expect(JSON.parse(plan.diff_json as string)).toEqual({ from: null, to: "r1", added: [], withdrawn: [] });
    expect(kit.rows("SELECT action FROM event ORDER BY origin_seq")).toEqual([{ action: "contract.drafted" }, { action: "contract.accepted" }]);
    expect(kit.rows("SELECT payload_json, entity_refs_json FROM event WHERE action = 'contract.accepted'")).toEqual([{
      payload_json: '{"change_request_id":null,"decision_id":"d1","plan_rev_no":1,"plan_revision_id":"p1","previous_plan_revision_id":null,"revision_id":"r1"}',
      entity_refs_json: '[{"id":"c1","rev":7,"type":"campaign"},{"id":"r1","rev":1,"type":"product_contract_revision"},{"id":"d1","rev":1,"type":"decision"},{"id":"p1","rev":1,"type":"plan_revision"}]',
    }]);
  });

  it("снимок требований при принятии: только действующие, по id; они же в added", () => {
    ok(draft(5));
    ok((tx) => addRequirement(tx, caller(6), { id: "q2" }, { draft_id: "r1", code: "R2", text: "Закрывается" }));
    ok((tx) => addRequirement(tx, caller(7), { id: "q1" }, { draft_id: "r1", code: "R1", text: "Открывается" }));
    ok((tx) => addRequirement(tx, caller(8), { id: "q3" }, { draft_id: "r1", code: "R3", text: "Лишнее" }));
    ok((tx) => withdrawRequirement(tx, caller(9), { decisionId: "d0" }, { draft_id: "r1", requirement_id: "q3", basis: "Передумали" }));
    expect(ok(accept(10))).toMatchObject({ ok: true, value: { campaignRev: 11 } });
    const scope = JSON.parse(kit.row("SELECT scope_json FROM product_contract_revision")!.scope_json as string);
    expect(scope.requirements).toEqual([{ id: "q1", code: "R1", text: "Открывается" }, { id: "q2", code: "R2", text: "Закрывается" }]);
    expect(JSON.parse(kit.row("SELECT diff_json FROM plan_revision")!.diff_json as string))
      .toEqual({ from: null, to: "r1", added: ["q1", "q2"], withdrawn: [] });
  });

  it("принятая ревизия неизменяема: любая из четырёх функций → immutable_revision", () => {
    ok(draft(5));
    ok((tx) => addRequirement(tx, caller(6), { id: "q1" }, { draft_id: "r1", code: "R1", text: "Открывается" }));
    ok(accept(7));
    changeRequest("cr1");
    refused(draft(8, "r1", { ...DRAFT, change_request_id: "cr1" }), "immutable_revision");
    refused((tx) => addRequirement(tx, caller(8), { id: "q9" }, { draft_id: "r1", code: "R9", text: "x" }), "immutable_revision");
    refused((tx) => withdrawRequirement(tx, caller(8), { decisionId: "d9" }, { draft_id: "r1", requirement_id: "q1", basis: "x" }), "immutable_revision");
    refused(accept(8), "immutable_revision");
  });

  it("superseded неизменяема так же", () => {
    revisionRow("r0", 1, "superseded");
    refused(accept(5, { draft_id: "r0", basis: "x" }), "immutable_revision");
    refused((tx) => addRequirement(tx, caller(5), { id: "q9" }, { draft_id: "r0", code: "R9", text: "x" }), "immutable_revision");
  });

  it("второй черновик при принятом контракте: без запроса изменения — отказ, с cr1 — номер 2 и предыдущая r1", () => {
    ok(draft(5));
    ok(accept(6));
    changeRequest("cr1");
    const before = kit.rows("SELECT * FROM product_contract_revision WHERE id = 'r1'");
    refused(draft(7, "r2"), "change_request_required");
    expect(ok(draft(7, "r2", { ...DRAFT, change_request_id: "cr1" })))
      .toEqual({ ok: true, value: { revisionId: "r2", revNo: 2, previousId: "r1", campaignRev: 8 } });
    expect(JSON.parse(kit.row("SELECT scope_json FROM product_contract_revision WHERE id = 'r2'")!.scope_json as string).change_request_id).toBe("cr1");
    expect(kit.rows("SELECT * FROM product_contract_revision WHERE id = 'r1'")).toEqual(before);
    expect(JSON.parse(kit.row("SELECT payload_json FROM event ORDER BY origin_seq DESC LIMIT 1")!.payload_json as string))
      .toEqual({ previous_id: "r1", rev_no: 2, revision_id: "r2" });
  });
});

describe("строки 1–5: вход, кампания, область, ревизия, состояние", () => {
  it.each<[string, unknown]>([
    ["пустое", {}], ["нет purpose", { ...DRAFT, purpose: undefined }], ["пустая строка", { ...DRAFT, delivery: " " }],
    ["scenarios пуст", { ...DRAFT, scenarios: [] }], ["acceptance пуст", { ...DRAFT, acceptance: [] }],
    ["пустая строка в списке", { ...DRAFT, exclusions: [""] }], ["лишнее поле", { ...DRAFT, extra: 1 }],
    ["change_request_id null", { ...DRAFT, change_request_id: null }], ["null", null],
  ])("строка 1: черновик, %s — invalid_payload", (_name, input) => {
    refused(draft(5, "r1", input), "invalid_payload");
  });

  it.each<[string, unknown]>([["без основания", { draft_id: "r1" }], ["основание пустое", { draft_id: "r1", basis: "" }]])(
    "строка 1: принятие %s — invalid_payload", (_name, input) => {
      ok(draft(5));
      refused(accept(6, input), "invalid_payload");
    });

  it.each<[string, unknown]>([["нет", undefined], ["дробная", 5.5], ["отрицательная", -1], ["строка", "5"]])(
    "строка 1: ожидаемая ревизия %s — invalid_payload", (_name, expectedRev) => {
      refused((tx) => draftContract(tx, { ...caller(5), expectedRev: expectedRev as number }, { id: "r1" }, DRAFT), "invalid_payload");
    });

  it("строка 1: пустой идентификатор новой строки — invalid_payload", () => {
    refused(draft(5, ""), "invalid_payload");
    ok(draft(5));
    refused(accept(6, { draft_id: "r1", basis: "x" }, { decisionId: "", planRevisionId: "p1" }), "invalid_payload");
  });

  it("строка 1 раньше строки 2", () => {
    refused(draft(5, "r1", {}, "нет"), "invalid_payload");
  });

  it("строка 2: кампании нет — campaign_not_found, раньше проверки принадлежности", () => {
    refused(draft(5, "r1", DRAFT, "нет"), "campaign_not_found");
    refused(draft(5, "r1", { ...DRAFT, change_request_id: "чужой" }, "нет"), "campaign_not_found");
  });

  it("строка 3: запрос изменения другой кампании или несуществующий — scope_mismatch, и при устаревшей ревизии", () => {
    changeRequest("cr2", "c2");
    refused(draft(5, "r1", { ...DRAFT, change_request_id: "cr2" }), "scope_mismatch");
    refused(draft(5, "r1", { ...DRAFT, change_request_id: "нет" }), "scope_mismatch");
    refused(draft(4, "r1", { ...DRAFT, change_request_id: "cr2" }), "scope_mismatch");
  });

  it("строка 3: ревизия другой кампании — целью принятия и id нового черновика", () => {
    revisionRow("x1", 1, "draft", "c2");
    refused(accept(5, { draft_id: "x1", basis: "x" }), "scope_mismatch");
    refused(accept(5, { draft_id: "нет", basis: "x" }), "scope_mismatch");
    refused(draft(5, "x1"), "scope_mismatch");
  });

  it("строка 4: ожидаемая ревизия не равна campaign.rev — conflict единицы работы, раньше состояния", () => {
    conflicted(draft(4));
    conflicted(draft(6));
    setCampaign("state", "completed");
    conflicted(draft(4));
  });

  it.each([["completed", "campaign_completed"], ["cancelled", "campaign_state_invalid"], ["paused", "campaign_paused"]])(
    "строка 5, (5): кампания %s — %s, и у принятия", (state, code) => {
      ok(draft(5));
      setCampaign("state", state);
      refused(draft(6, "r2"), code);
      refused(accept(6), code);
    });

  it("кампания в state = draft черновик принимает", () => {
    setCampaign("state", "draft");
    expect(ok(draft(5))).toMatchObject({ ok: true });
  });
});

describe("строки 6–7, 12: открытый черновик и принятый контракт", () => {
  it("строка 6: второй черновик — draft_exists, раньше строки 7", () => {
    ok(draft(5));
    refused(draft(6, "r2"), "draft_exists");
    revisionRow("r0", 2, "accepted");
    refused(draft(6, "r2"), "draft_exists");
  });

  it("строка 7: принятый контракт виден и по campaign.contract_rev_id", () => {
    setCampaign("contract_rev_id", "утрачен");
    refused(draft(5), "change_request_required");
  });

  it("строка 12: принятие поверх принятого — change_request_required", () => {
    ok(draft(5));
    ok(accept(6));
    changeRequest("cr1");
    ok(draft(7, "r2", { ...DRAFT, change_request_id: "cr1" }));
    refused(accept(8, { draft_id: "r2", basis: "x" }, { decisionId: "d2", planRevisionId: "p2" }), "change_request_required");
  });
});

describe("(7) номера ревизий: history_invalid", () => {
  it("строка с rev_no = 3 при отсутствии второй: ни черновика, ни принятия", () => {
    revisionRow("r1", 1, "superseded");
    revisionRow("r3", 3, "draft");
    refused(accept(5, { draft_id: "r3", basis: "x" }), "history_invalid");
    kit.st.port.run("UPDATE product_contract_revision SET status = 'superseded' WHERE id = 'r3'");
    refused(draft(5, "r4"), "history_invalid");
  });

  it("пропуск в номерах плана — принятие history_invalid", () => {
    ok(draft(5));
    kit.st.port.run("INSERT INTO plan_revision (id, campaign_id, rev_no, created_at, updated_at, created_by) VALUES ('p0', 'c1', 2, 1, 1, 'seed')");
    refused(accept(6), "history_invalid");
  });

  it("предыдущая ревизия плана возвращается в результате и в событии", () => {
    ok(draft(5));
    kit.st.port.run("INSERT INTO plan_revision (id, campaign_id, rev_no, created_at, updated_at, created_by) VALUES ('p0', 'c1', 1, 1, 1, 'seed')");
    expect(ok(accept(6))).toMatchObject({ ok: true, value: { planRevNo: 2, previousPlanRevisionId: "p0" } });
    expect(JSON.parse(kit.row("SELECT payload_json FROM event WHERE action = 'contract.accepted'")!.payload_json as string))
      .toMatchObject({ plan_rev_no: 2, previous_plan_revision_id: "p0" });
  });

  it("номера контракта и плана раздельные и по кампании", () => {
    revisionRow("x1", 1, "superseded", "c2");
    revisionRow("r0", 1, "superseded");
    expect(ok(draft(5))).toMatchObject({ ok: true, value: { revNo: 2, previousId: "r0" } });
    expect(ok(accept(6))).toMatchObject({ ok: true });
    expect(kit.row("SELECT rev_no FROM plan_revision")).toEqual({ rev_no: 1 });
  });
});

describe("(6), (9): гонка ревизий и атомарность", () => {
  it("(6) две команды при ревизии 6: один успех, один conflict", () => {
    ok(draft(5));
    expect(ok((tx) => addRequirement(tx, caller(6), { id: "q1" }, { draft_id: "r1", code: "R1", text: "a" }))).toMatchObject({ ok: true });
    conflicted(accept(6));
    expect(campaign()).toMatchObject({ rev: 7 });
  });

  const BROKEN = "CREATE TRIGGER broken_journal BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'журнал'); END";

  it("(9) сбой записи события черновика — ни ревизии, ни роста campaign.rev", () => {
    kit.st.port.run(BROKEN);
    const before = snapshot();
    expect(unit(draft(5))).toMatchObject({ ok: false, error: { code: "constraint_violation" } });
    expect(snapshot()).toEqual(before);
  });

  it("(9) сбой записи события принятия — ни решения, ни плана, контракт остаётся черновиком", () => {
    ok(draft(5));
    kit.st.port.run(BROKEN);
    const before = snapshot();
    expect(unit(accept(6))).toMatchObject({ ok: false, error: { code: "constraint_violation" } });
    expect(snapshot()).toEqual(before);
  });
});

const actorCaller = (expectedRev: number, actor: unknown): Caller => ({ ...caller(expectedRev), actor: actor as Caller["actor"] });
const acceptBy = (actor: unknown, rev = 6, draftId = "r1") =>
  (tx: Tx) => acceptContract(tx, actorCaller(rev, actor), { decisionId: "d1", planRevisionId: "p1" }, { draft_id: draftId, basis: "Проверено" });
const AGENT = { kind: "agent", id: "a1" };
const AUTOMATION = { kind: "automation", id: "s1" };

describe("автор решения (D560): строки 1 и 5а", () => {
  it("принятие пользователем u1: authorized_by = user, автор строк — u1", () => {
    ok(draft(5));
    expect(ok(acceptBy({ kind: "user", id: "u1" }))).toMatchObject({ ok: true });
    expect(kit.row("SELECT authorized_by, created_by FROM decision")).toEqual({ authorized_by: "user", created_by: "u1" });
    expect(kit.row("SELECT created_by FROM plan_revision")).toEqual({ created_by: "u1" });
    expect(JSON.parse(kit.row("SELECT actor_json FROM event WHERE action = 'contract.accepted'")!.actor_json as string))
      .toEqual({ kind: "user", id: "u1" });
  });

  it.each([["агент", AGENT], ["автоматика", AUTOMATION]])("строка 5а: принимает %s — owner_required", (_name, actor) => {
    ok(draft(5));
    refused(acceptBy(actor), "owner_required");
  });

  it.each<[string, unknown]>([
    ["субъекта нет", undefined], ["null", null], ["без id", { kind: "user" }], ["без вида", { id: "u1" }],
    ["пустой id", { kind: "user", id: "" }], ["пустой вид", { kind: " ", id: "u1" }],
  ])("строка 1: %s — invalid_payload", (_name, actor) => {
    ok(draft(5));
    refused(acceptBy(actor), "invalid_payload");
  });

  it("порядок: строки 3, 4 и 5 раньше 5а, строка 5а раньше 9 и 12", () => {
    ok(draft(5));
    refused(acceptBy(AGENT, 6, "нет"), "scope_mismatch");
    conflicted(acceptBy(AGENT, 5));
    setCampaign("state", "paused");
    refused(acceptBy(AGENT), "campaign_paused");
    setCampaign("state", "active");
    ok(accept(6));
    refused(acceptBy(AGENT, 7), "owner_required");
    changeRequest("cr1");
    ok(draft(7, "r2", { ...DRAFT, change_request_id: "cr1" }));
    refused(acceptBy(AGENT, 8, "r2"), "owner_required");
  });

  it("черновик и требование агенту доступны: ограничены только принятие и отзыв", () => {
    expect(ok((tx) => draftContract(tx, actorCaller(5, AGENT), { id: "r1" }, DRAFT))).toMatchObject({ ok: true });
    expect(ok((tx) => addRequirement(tx, actorCaller(6, AGENT), { id: "q1" }, { draft_id: "r1", code: "R1", text: "a" })))
      .toMatchObject({ ok: true });
  });
});

describe("порченый scope_json черновика: принятие отказывает history_invalid", () => {
  const scope = { v: 1, scenarios: ["Старт"], configurations: [], delivery: "BB", authority: "чтение", change_request_id: null };
  it.each<[string, string | null]>([
    ["NULL", null], ["пустая строка", ""], ["битый JSON", "{"], ["JSON null", "null"], ["список", "[]"], ["строка", '"x"'],
    ["пустой объект", "{}"], ["без change_request_id", JSON.stringify({ ...scope, change_request_id: undefined })],
    ["change_request_id числом", JSON.stringify({ ...scope, change_request_id: 5 })],
    ["другая версия", JSON.stringify({ ...scope, v: 2 })], ["scenarios не список", JSON.stringify({ ...scope, scenarios: "Старт" })],
    ["лишнее поле", JSON.stringify({ ...scope, requirements: [] })],
  ])("%s", (_name, stored) => {
    ok(draft(5));
    kit.st.port.run("UPDATE product_contract_revision SET scope_json = ? WHERE id = 'r1'", [stored]);
    refused(accept(6), "history_invalid");
  });
});

describe("признак «принят» по статусу ревизии, когда ссылка кампании пуста", () => {
  it("черновик без запроса изменения — change_request_required", () => {
    revisionRow("r0", 1, "accepted");
    refused(draft(5), "change_request_required");
  });

  it("принятие другого черновика — change_request_required", () => {
    ok(draft(5));
    revisionRow("r0", 2, "accepted");
    refused(accept(6), "change_request_required");
  });
});

describe("строка 1: время вызывающего — целое число миллисекунд", () => {
  const at = (expectedRev: number, now: unknown): Caller => ({ ...caller(expectedRev), now: now as number });
  it.each<[string, unknown]>([["дробное", 100.5], ["NaN", Number.NaN], ["бесконечность", Number.POSITIVE_INFINITY], ["строка", "100"], ["null", null], ["нет", undefined]])(
    "%s — invalid_payload у всех четырёх переходов, без записей", (_name, now) => {
      refused((tx) => draftContract(tx, at(5, now), { id: "r1" }, DRAFT), "invalid_payload");
      ok(draft(5));
      ok((tx) => addRequirement(tx, caller(6), { id: "q1" }, { draft_id: "r1", code: "R1", text: "a" }));
      refused((tx) => addRequirement(tx, at(7, now), { id: "q2" }, { draft_id: "r1", code: "R2", text: "b" }), "invalid_payload");
      refused((tx) => withdrawRequirement(tx, at(7, now), { decisionId: "d0" }, { draft_id: "r1", requirement_id: "q1", basis: "x" }), "invalid_payload");
      refused((tx) => acceptContract(tx, at(7, now), { decisionId: "d1", planRevisionId: "p1" }, { draft_id: "r1", basis: "x" }), "invalid_payload");
    });
});
