import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent, type EventInput } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { captureJournalCut, readJournal, readHistoryWindow, historyPages } from "./event-reader.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

function add(tx: Tx, id: string, fields: Partial<EventInput> = {}) {
  appendEvent(tx, {
    id, originNodeId: "bb", sourceTs: 1000, receivedTs: 3000, confidence: "observed",
    actor: { kind: "system", id: "dispatcher" }, correlationId: "c", result: "ok",
    entityRefs: [{ type: "task", id: "A", rev: 1 }], action: "attempt.state_changed", ...fields,
  });
}

it.each([[3000, 2500], [2500, 3000]])("ADR15: часы и доставка %i/%i не меняют порядок источника", (first, last) => {
  expect(uow.run(tx => {
    add(tx, "x", { originSeq: 7, sourceTs: 2000, receivedTs: first, payload: { rev: 1, to: "running" } });
    add(tx, "y", { originSeq: 8, receivedTs: last, payload: { rev: 2, to: "finished" } });
    const cut = captureJournalCut(tx, 3000);
    expect(cut).toEqual({ asOfMs: 3000, seq: 2, origins: [["bb", 8]] });
    expect(readJournal(tx, cut, new Set([1, 2]))).toMatchObject([
      { id: "x", origin_seq: 7, source_ts: 2000, payload_json: '{"rev":1,"to":"running"}' },
      { id: "y", origin_seq: 8, source_ts: 1000, payload_json: '{"rev":2,"to":"finished"}' },
    ]);
  }).ok).toBe(true);
});

it("ADR15: четыре включительные границы, неизвестный источник и повтор старого среза", () => {
  expect(uow.run(tx => {
    expect(readJournal(tx, captureJournalCut(tx, 3000), new Set())).toEqual([]);
    add(tx, "creation", { sourceTs: 3000 });
    add(tx, "future", { sourceTs: 3001 });
    add(tx, "late", { receivedTs: 3001 });
    add(tx, "foreign", { originNodeId: "other" });
    add(tx, "gap", { action: "attempt.activity_gap", payload: { rev: 4, start_ms: 1000, end_ms: 2000 } });
    add(tx, "turn", { action: "turn", payload: { seq: 1, through_ms: 3000 } });
    const allowed = new Set([1, 2, 3, 4, 5, 6, 7]);
    const cut = { seq: 6, origins: [["bb", 5]], asOfMs: 3000 } as const;
    expect(readJournal(tx, { ...cut, seq: 5 }, allowed).map(e => e.id)).toEqual(["creation", "gap"]);
    expect(readJournal(tx, { ...cut, origins: [["bb", 1]] }, allowed).map(e => e.id)).toEqual(["creation"]);
    const rows = readJournal(tx, cut, allowed);
    expect(rows).toMatchObject([
      { id: "creation", confidence: "observed", entity_refs_json: '[{"id":"A","rev":1,"type":"task"}]' },
      { id: "gap", payload_json: '{"end_ms":2000,"rev":4,"start_ms":1000}' },
      { id: "turn", seq: 6, payload_json: '{"seq":1,"through_ms":3000}' },
    ]);
    add(tx, "backfill");
    expect(readJournal(tx, cut, allowed)).toEqual(rows);
    expect(readJournal(tx, captureJournalCut(tx, 3000), allowed).map(e => e.id)).toEqual(["creation", "gap", "turn", "backfill", "foreign"]);
  }).ok).toBe(true);
});

const scope = { project: "P", tasks: new Set(["A"]), stage: "author", round: 1 };
const candidate = (id: string, seq: number) => ({ id, seq, project: "P", task: "A", stage: "author", round: 1 });

it("ADR15: 2001 регистрация одного времени, курсор без повторов до отбора похожих", () => {
  expect(uow.run(tx => {
    const rows = Array.from({ length: 2001 }, (_, i) => candidate(String(i + 1).padStart(4, "0"), i + 1));
    for (const row of rows) add(tx, row.id);
    const window = readHistoryWindow(tx, captureJournalCut(tx, 3000), scope, rows);
    expect(window).toHaveLength(2000);
    expect(window[0].id).toBe("2001");
    expect(window.at(-1)?.id).toBe("0002");
    expect(new Set(window.map(r => r.id)).size).toBe(2000);
    expect(window.some(r => r.id === "0001")).toBe(false);
  }).ok).toBe(true);
});

it("ADR15: область, раунд, границы журнала и байты UTF-8 по id наблюдения", () => {
  expect(uow.run(tx => {
    add(tx, "old", { receivedTs: 2000 });
    add(tx, "new");
    add(tx, "future", { sourceTs: 3001 });
    const cut = captureJournalCut(tx, 3000);
    add(tx, "later");
    const rows = [
      candidate("z", 1), candidate("\ue000", 2), candidate("𐀀", 2), candidate("future", 3), candidate("later", 4),
      { ...candidate("B", 2), task: "B" }, { ...candidate("Q", 2), project: "Q" },
      { ...candidate("qa", 2), stage: "qa" }, { ...candidate("round", 2), round: 2 },
    ];
    expect(readHistoryWindow(tx, cut, scope, rows).map(r => r.id)).toEqual(["𐀀", "\ue000", "z"]);
    expect(readHistoryWindow(tx, cut, { ...scope, tasks: new Set<string>() }, rows)).toEqual([]);
    expect(() => readJournal(tx, { ...cut, origins: [["bb", 1], ["bb", 2]] }, new Set([1]))).toThrow();
    expect(() => readHistoryWindow(tx, cut, scope, [candidate("x", 1), candidate("x", 2)])).toThrow();
  }).ok).toBe(true);
});

it("ADR15: невидимая регистрация не портит повтор, точный дубль занимает одно место", () => {
  expect(uow.run(tx => {
    add(tx, "x");
    const cut = captureJournalCut(tx, 3000);
    add(tx, "y");
    const rows = [candidate("A", 1), candidate("A", 1), candidate("A", 2)];
    expect(readHistoryWindow(tx, cut, scope, rows)).toEqual([{ id: "A", received_ts: 3000, seq: 1 }]);
  }).ok).toBe(true);
});

const boundary = { seq: 10, origins: [["bb", 7], ["other", 6]], asOfMs: 3000 } as const;

it.each([
  [10, 7, 3000, 3000, "bb", ["edge"]],
  [11, 7, 3000, 3000, "bb", []],
  [10, 8, 3000, 3000, "bb", []],
  [10, 7, 3001, 3000, "bb", []],
  [10, 7, 3000, 3001, "bb", []],
  [10, 7, 3000, 3000, "other", []],
] as const)("P3D-09: граница %i/%i/%i/%i источника %s", (seq, originSeq, sourceTs, receivedTs, originNodeId, ids) => {
  expect(uow.run(tx => {
    for (let i = 1; i < seq; i++) add(tx, "pad" + i, { originNodeId: "padding" });
    add(tx, "edge", { originNodeId, originSeq, sourceTs, receivedTs });
    expect(readJournal(tx, boundary, new Set([seq])).map(row => row.id)).toEqual(ids);
    if (receivedTs === 3001) {
      expect(readJournal(tx, { ...boundary, asOfMs: 3001 }, new Set([seq])).map(row => row.id)).toEqual(["edge"]);
    }
  }).ok).toBe(true);
});

it("P3D-09: страницы по две строки, вставка между ними и полная история попытки", () => {
  expect(uow.run(tx => {
    const rows = Array.from({ length: 2001 }, (_, i) => candidate(String(i + 1).padStart(4, "0"), i + 1));
    for (const row of rows) add(tx, row.id, { payload: { attempt_id: "a1" } });
    const cut = captureJournalCut(tx, 3000);
    expect(readJournal(tx, cut, new Set(rows.map(r => r.seq)))).toHaveLength(2001);
    rows.push({ ...candidate("X", 1), project: "Q" }, { ...candidate("Y", 1), stage: "qa" });
    const pages = historyPages(tx, cut, scope, rows, 2);
    expect(pages.next().value?.map(r => r.id)).toEqual(["2001", "2000"]);
    add(tx, "1999a");
    rows.push(candidate("1999a", 2002));
    const rest = [...pages];
    expect(rest).toHaveLength(999);
    expect(rest[0].map(r => r.id)).toEqual(["1999", "1998"]);
    expect(rest.at(-1)?.map(r => r.id)).toEqual(["0003", "0002"]);
    const ids = rest.flat().map(r => r.id);
    expect(new Set(["2001", "2000", ...ids]).size).toBe(2000);
    expect(ids).not.toContain("0001");
    expect(ids).not.toContain("1999a");
    expect(readHistoryWindow(tx, captureJournalCut(tx, 3000), scope, rows)[2].id).toBe("1999a");
  }).ok).toBe(true);
}, 60000);

it.each([
  [10, 7, 3000, 3000],
  [11, 7, 3000, 3000],
  [10, 8, 3000, 3000],
  [10, 7, 3001, 3000],
  [10, 7, 3000, 3001],
])("T945-01: чужая задача bb %i/%i/%i/%i не попадает в срез A", (seq, originSeq, sourceTs, receivedTs) => {
  expect(uow.run(tx => {
    add(tx, "A", { sourceTs: 3000 });
    for (let i = 2; i < seq; i++) add(tx, "pad" + i, { originNodeId: "padding" });
    add(tx, "B", { originSeq, sourceTs, receivedTs, entityRefs: [{ type: "task", id: "B", rev: 1 }], payload: { private: "B" } });
    expect(readJournal(tx, boundary, new Set([1])).map(r => r.id)).toEqual(["A"]);
    const cut = captureJournalCut(tx, 3001);
    expect(readJournal(tx, cut, new Set([1])).map(r => r.id)).toEqual(["A"]);
    expect(readJournal(tx, cut, new Set([seq])).map(r => r.id)).toEqual(["B"]);
    expect(readJournal(tx, cut, new Set())).toEqual([]);
  }).ok).toBe(true);
});

it("T945-01: разрешены только доказанные регистрации, от создания до разрыва и хода", () => {
  expect(uow.run(tx => {
    add(tx, "create", { payload: { rev: 1, from: null, to: "queued" } });
    add(tx, "mixed", { entityRefs: [{ type: "task", id: "A", rev: 1 }, { type: "task", id: "B", rev: 1 }] });
    add(tx, "dispatch", { payload: { rev: 2, from: "queued", to: "dispatching" } });
    add(tx, "run", { payload: { rev: 3, from: "dispatching", to: "running" } });
    add(tx, "gap", { action: "attempt.activity_gap", payload: { start_ms: 1000, end_ms: 2000, rev: 3 } });
    add(tx, "turn", { action: "turn", entityRefs: [{ type: "execution_attempt", id: "a1", rev: 3 }],
      payload: { thread_id: "h", turn_id: "u", turn_no: 1, seq: 1, kind: "start", through_ms: 3000 } });
    const cut = captureJournalCut(tx, 3000);
    const rows = readJournal(tx, cut, new Set([1, 3, 4, 5, 6]));
    expect(rows.map(r => r.id)).toEqual(["create", "dispatch", "run", "gap", "turn"]);
    expect(rows[4]).toMatchObject({ seq: 6, origin_seq: 6, source_ts: 1000, received_ts: 3000,
      payload_json: '{"kind":"start","seq":1,"thread_id":"h","through_ms":3000,"turn_id":"u","turn_no":1}' });
    expect(() => readJournal(tx, cut, new Set([1, NaN]))).toThrow();
  }).ok).toBe(true);
});

it.each([[0, 0], [1, 1], [1999, 1999], [2000, 2000], [2001, 2000]])("T945-03: %i кандидатов → %i строк", (n, size) => {
  expect(uow.run(tx => {
    add(tx, "a");
    const rows = Array.from({ length: n }, (_, i) => candidate(String(i + 1).padStart(4, "0"), 1));
    expect(readHistoryWindow(tx, captureJournalCut(tx, 3000), scope, rows)).toHaveLength(size);
  }).ok).toBe(true);
});

it("T944-03: 257-я запись старше, но её id больше. Повтор, подмена и отказ второй страницы", () => {
  expect(uow.run(tx => {
    add(tx, "new");
    add(tx, "old", { receivedTs: 2999 });
    const cut = captureJournalCut(tx, 3000);
    const rows = Array.from({ length: 256 }, (_, i) => candidate(String(i + 1).padStart(4, "0"), 1));
    rows.push(candidate("z", 2));
    const pages = historyPages(tx, cut, scope, rows, 256);
    const first = pages.next().value!;
    expect(first).toHaveLength(256);
    Object.assign(first[255], { id: "fake", received_ts: 0 });
    expect(pages.next().value).toEqual([{ id: "z", seq: 2, received_ts: 2999 }]);
    expect(pages.next().done).toBe(true);
    const window = readHistoryWindow(tx, cut, scope, rows);
    expect(window).toHaveLength(257);
    expect(window.slice(255).map(r => r.id)).toEqual(["0001", "z"]);
    expect(readHistoryWindow(tx, cut, scope, [...rows].reverse())).toEqual(window);
    let calls = 0;
    const broken: Tx = { ...tx, all(sql, params) {
      if (++calls === 2) throw new Error("Сбой чтения");
      return tx.all(sql, params);
    } };
    expect(() => readHistoryWindow(broken, cut, scope, rows)).toThrow("Сбой чтения");
    expect(() => historyPages(tx, cut, scope, rows, 0).next()).toThrow();
  }).ok).toBe(true);
});
