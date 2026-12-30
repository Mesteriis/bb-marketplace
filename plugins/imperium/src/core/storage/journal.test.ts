// P3A-05, проверки (1), (2), (4), (5), (6): журнал событий.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { SqlConstraintError } from "./sql-port.ts";
import { GENESIS_HASH, verifyChain } from "./hash-chain.ts";
import { appendEvent, findEventByOrigin, saveJournalCheckpoints, verifyJournal, type EventInput } from "./journal.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

let counter = 0;
const ev = (over: Partial<EventInput> = {}): EventInput => ({
  id: `e${++counter}`,
  originNodeId: "n1",
  sourceTs: 1000,
  receivedTs: 1001,
  confidence: "observed",
  actor: { kind: "user", id: "owner" },
  action: "task.created",
  reason: "тест",
  correlationId: "c1",
  causationId: "k0",
  entityRefs: [{ type: "task", id: "t1", rev: 1 }],
  result: "ok",
  payload: { title: "Задача" },
  ...over,
});

const lastHash = (node = "n1") => st.port.get<{ hash: string }>("SELECT hash FROM event WHERE origin_node_id=? ORDER BY origin_seq DESC LIMIT 1", [node])!.hash;
const seqs = (node = "n1") => st.port.all<{ origin_seq: number }>("SELECT origin_seq FROM event WHERE origin_node_id=? ORDER BY origin_seq", [node]).map((r) => r.origin_seq);

describe("(1) дедупликация пары (origin_node_id, origin_seq)", () => {
  it("повтор пары (n1, 5): строка не создана, возвращён существующий id", () => {
    const first = uow.run((tx) => appendEvent(tx, ev({ id: "first", originSeq: 5 })));
    expect(first.ok && first.value).toEqual({ id: "first", originSeq: 5, duplicate: false });
    const again = uow.run((tx) => appendEvent(tx, ev({ id: "second", originSeq: 5 })));
    expect(again.ok && again.value).toEqual({ id: "first", originSeq: 5, duplicate: true });
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 1 });
    expect(st.port.get("SELECT id FROM event WHERE origin_seq=5")).toEqual({ id: "first" });
  });

  it("findEventByOrigin: найдено / не найдено", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "x", originSeq: 5 })));
    expect(uow.read((r) => findEventByOrigin(r, "n1", 5))).toEqual({ id: "x" });
    expect(uow.read((r) => findEventByOrigin(r, "n1", 6))).toBeUndefined();
    expect(uow.read((r) => findEventByOrigin(r, "n2", 5))).toBeUndefined();
  });

  it("прямой INSERT OR IGNORE и ON CONFLICT DO NOTHING дубля пары → SqlConstraintError: event is append-only", () => {
    uow.run((tx) => appendEvent(tx, ev({ originSeq: 5 })));
    const cols = "(id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by)";
    const vals = "('dup', 'n1', 5, 1, 1, 'observed', 'a', 'ok', 1, 1, 'x')";
    expect(() => st.port.run(`INSERT OR IGNORE INTO event ${cols} VALUES ${vals}`)).toThrow(SqlConstraintError);
    expect(() => st.port.run(`INSERT OR IGNORE INTO event ${cols} VALUES ${vals}`)).toThrow("event is append-only");
    expect(() => st.port.run(`INSERT INTO event ${cols} VALUES ${vals} ON CONFLICT DO NOTHING`)).toThrow("event is append-only");
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 1 });
  });

  it("повтор того же id при новой паре — конфликт схемы (constraint_violation), не молчаливый дубль", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "same" })));
    const r = uow.run((tx) => appendEvent(tx, ev({ id: "same" })));
    expect(!r.ok && r.error.code).toBe("constraint_violation");
    expect(seqs()).toEqual([1]);
  });

  it("дедупликация входящих (inbox): ON CONFLICT DO NOTHING, changes=0 → обработчик не вызывается", () => {
    let calls = 0;
    const receive = () => {
      const r = st.port.run(
        "INSERT INTO inbox (id, source, source_key, payload_json, received_ts, created_at, updated_at, created_by) VALUES (?, 'node:n2', 'node:n2:7', '{}', 1, 1, 1, 'x') ON CONFLICT(source, source_key) DO NOTHING",
        [`i${++counter}`],
      );
      if (r.changes > 0) calls++;
    };
    receive();
    receive();
    expect(calls).toBe(1);
  });
});

describe("(2) origin_seq монотонен без пропусков", () => {
  it("три события подряд → 1,2,3; два узла считаются раздельно", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n2" })));
    expect(seqs("n1")).toEqual([1, 2, 3]);
    expect(seqs("n2")).toEqual([1]);
  });

  it("откат после второго события: остаются 1,2, следующее получает 3", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => appendEvent(tx, ev()));
    expect(() =>
      uow.run((tx) => {
        appendEvent(tx, ev());
        throw new Error("сбой после записи");
      }),
    ).toThrow("сбой после записи");
    expect(seqs()).toEqual([1, 2]);
    const next = uow.run((tx) => appendEvent(tx, ev()));
    expect(next.ok && next.value.originSeq).toBe(3);
    expect(seqs()).toEqual([1, 2, 3]);
  });

  it("явный origin_seq меньше или равный последнему и не существующий — отказ out_of_order", () => {
    uow.run((tx) => appendEvent(tx, ev({ originSeq: 5 })));
    const r = uow.run((tx) => appendEvent(tx, ev({ originSeq: 3 })));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatchObject({ code: "invalid_argument", reason: "origin_seq_out_of_order" });
    expect(seqs()).toEqual([5]);
    const later = uow.run((tx) => appendEvent(tx, ev({ originSeq: 9 })));
    expect(later.ok).toBe(true);
    expect(seqs()).toEqual([5, 9]);
  });
});

describe("(4) UPDATE и DELETE журнала падают", () => {
  it("UPDATE event SET reason / DELETE FROM event → append-only", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    expect(() => st.port.run("UPDATE event SET reason='x'")).toThrow("event is append-only");
    expect(() => st.port.run("DELETE FROM event")).toThrow("event is append-only");
    expect(() => st.port.run("INSERT OR REPLACE INTO event (seq, id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES (1, 'r', 'n9', 1, 1, 1, 'observed', 'a', 'ok', 1, 1, 'x')")).toThrow("event is append-only");
    expect(st.port.get("SELECT reason FROM event")).toEqual({ reason: "тест" });
  });
});

describe("(5) хэш-цепочка при записи и проверка при старте", () => {
  it("P3A-05c: source_ts вне конечных чисел в хэш не представим — отказ записи, строк 0", () => {
    expect(uow.run((tx) => appendEvent(tx, ev({ sourceTs: Number.NaN })))).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "payload_not_canonical" } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it("(6) P3A-05c: запись пишет только формат 2", () => {
    expect(uow.run((tx) => appendEvent(tx, ev()))).toMatchObject({ ok: true });
    expect(st.port.all("SELECT hash_format FROM event")).toEqual([{ hash_format: 2 }]);
  });

  it("первая запись источника: prev_hash = константа; следующая ссылается на hash предыдущей", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => appendEvent(tx, ev()));
    const rows = st.port.all<{ prev_hash: string; hash: string }>("SELECT prev_hash, hash FROM event ORDER BY origin_seq");
    expect(rows[0]!.prev_hash).toBe(GENESIS_HASH);
    expect(rows[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[1]!.prev_hash).toBe(rows[0]!.hash);
  });

  it("цепочки источников независимы: первая запись n2 тоже начинается с константы", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n2" })));
    expect(st.port.get("SELECT prev_hash FROM event WHERE origin_node_id='n2'")).toEqual({ prev_hash: GENESIS_HASH });
  });

  it("нетронутая цепочка → ok, подмена payload события №3 → firstBadSeq 3", () => {
    for (let i = 0; i < 4; i++) uow.run((tx) => appendEvent(tx, ev()));
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{\"title\":\"подмена\"}' WHERE origin_seq=3");
    expect(verifyChain(st.port, "n1")).toEqual({ ok: false, firstBadSeq: 3 });
  });

  it("verifyJournal читает: порча → badOrigins, health и события не пишутся; параметр now отсутствует", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    const clean = verifyJournal(uow);
    expect(clean).toEqual({ ok: true, badOrigins: [], verifiedUpTo: { n1: 3 }, points: [{ originNodeId: "n1", seq: 3, hash: lastHash() }] });
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{}' WHERE origin_seq=2");
    const bad = verifyJournal(uow);
    expect(bad).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 2 }], points: [] });
    for (const t of ["health_check", "health_event"]) expect(st.port.get(`SELECT COUNT(*) AS n FROM ${t}`)).toEqual({ n: 0 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'journal%'")).toEqual({ n: 0 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM event WHERE action='journal.tamper_suspected'")).toEqual({ n: 0 });
  });

  it("verifyJournal отдаёт вердикт и в безопасном режиме, ничего не записав", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    const safe = createUnitOfWork(st.port, () => "schema_too_new");
    expect(safe.run(() => 1).ok).toBe(false);
    expect(verifyJournal(safe)).toMatchObject({ ok: true, verifiedUpTo: { n1: 2 } });
  });

  it("Q-1: verifyJournal обращается к единице работы только через read (calls == [\"read\"]), now не принимает", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    const calls: string[] = [];
    const spy: UnitOfWork = {
      run: (fn) => (calls.push("run"), uow.run(fn)),
      read: (fn) => (calls.push("read"), uow.read(fn)),
    };
    expect(verifyJournal(spy, { full: true })).toMatchObject({ ok: true, verifiedUpTo: { n1: 2 } });
    expect(calls).toEqual(["read"]);
    expect(verifyJournal.length).toBeLessThanOrEqual(2); // (uow, options = {}): параметра `now` нет
  });

  it("saveJournalCheckpoints пишет через putMeta: автор точки и отказ в безопасном режиме", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    const points = verifyJournal(uow).points;
    uow.run((tx) => saveJournalCheckpoints(tx, points, 10));
    expect(st.port.get("SELECT created_by FROM meta WHERE key='journal_verified_seq:n1'")).toEqual({ created_by: "journal-verifier" });
    const safe = createUnitOfWork(st.port, () => "schema_too_new");
    const r = safe.run((tx) => saveJournalCheckpoints(tx, [{ originNodeId: "n2", seq: 1, hash: "a".repeat(64) }], 20));
    expect(!r.ok && r.error).toMatchObject({ code: "safe_mode" });
    expect(st.port.get("SELECT COUNT(*) AS n FROM meta WHERE key='journal_verified_seq:n2'")).toEqual({ n: 0 });
  });

  it("T535-01: посторонний ключ с похожим префиксом (подчёркивание — не шаблон LIKE) не даёт ложной порчи", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('journalXverifiedYseq:n9', '{\"seq\":3,\"hash\":\"" + "a".repeat(64) + "\"}', 1, 1, 'test')");
    expect(verifyJournal(uow)).toMatchObject({ ok: true, badOrigins: [], verifiedUpTo: { n1: 3 } });
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    expect(verifyJournal(uow)).toMatchObject({ ok: true, badOrigins: [] });
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("T535-02: источник «%s» — проверенная позиция сохраняется", (name) => {
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: name })));
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: name })));
    const v = verifyJournal(uow);
    expect(Object.entries(v.verifiedUpTo)).toEqual([[name, 2]]);
    expect(v.points).toHaveLength(1);
    uow.run((tx) => saveJournalCheckpoints(tx, v.points, 10));
    expect(verifyJournal(uow)).toMatchObject({ ok: true, badOrigins: [] });
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("T563-01: источника «%s» нет в журнале → значения нет, лишних ключей нет", (name) => {
    uow.run((tx) => appendEvent(tx, ev()));
    const v = verifyJournal(uow);
    expect(v.verifiedUpTo[name]).toBeUndefined();
    expect(Object.keys(v.verifiedUpTo)).toEqual(["n1"]);
    expect(JSON.stringify(v.verifiedUpTo)).toBe('{"n1":1}');
  });

  it("A07: запись растущей точки не затирает created_at существующей (10), updated_at = 30", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 30));
    expect(st.port.get("SELECT created_at, updated_at FROM meta WHERE key='journal_verified_seq:n1'")).toEqual({ created_at: 10, updated_at: 30 });
  });

  it("A18: событие без payload хранится как SQL NULL, а не строка 'null'", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "np", payload: undefined })));
    expect(st.port.get("SELECT payload_json FROM event WHERE id='np'")).toEqual({ payload_json: null });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
  });

  it("B07–B09: у источника есть точка (seq 3), но записей нет вовсе → badOrigins firstBadSeq 3", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    st.port.run("DROP TRIGGER event_no_delete");
    st.port.run("DELETE FROM event");
    const expected = { ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }], verifiedUpTo: {}, points: [] };
    expect(verifyJournal(uow)).toEqual(expected);
    expect(verifyJournal(uow, { full: true })).toEqual(expected);
  });

  it("B25: два источника — точки по ключам обоих", () => {
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n1" })));
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n2", originSeq: 5 })));
    const points = verifyJournal(uow).points;
    expect(points.map((p) => [p.originNodeId, p.seq])).toEqual([["n1", 1], ["n2", 5]]);
    uow.run((tx) => saveJournalCheckpoints(tx, points, 10));
    expect(st.port.all("SELECT key FROM meta WHERE key LIKE 'journal\\_verified\\_seq:%' ESCAPE '\\' ORDER BY key")).toEqual([
      { key: "journal_verified_seq:n1" }, { key: "journal_verified_seq:n2" },
    ]);
    expect(verifyJournal(uow)).toMatchObject({ ok: true, verifiedUpTo: { n1: 1, n2: 5 } });
  });

  it("B27/B28: после сохранения точек без роста журнала новых точек нет; с ростом одного источника — только его", () => {
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n1" })));
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n2" })));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    expect(verifyJournal(uow).points).toEqual([]);
    expect(verifyJournal(uow).verifiedUpTo).toEqual({ n1: 1, n2: 1 });
    uow.run((tx) => appendEvent(tx, ev({ originNodeId: "n2" })));
    expect(verifyJournal(uow).points.map((p) => [p.originNodeId, p.seq])).toEqual([["n2", 2]]);
  });

  const putRaw = (value: string): void => {
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('journal_verified_seq:n1', ?, 1, 1, 'test')", [value]);
  };
  it.each([
    ["seq = 0", '{"seq":0,"hash":"' + "a".repeat(64) + '"}'],
    ["seq отрицательный", '{"seq":-1,"hash":"' + "a".repeat(64) + '"}'],
    ["seq не число", '{"seq":"2","hash":"' + "a".repeat(64) + '"}'],
    ["seq дробный", '{"seq":1.5,"hash":"' + "a".repeat(64) + '"}'],
    ["hash не строка", '{"seq":2,"hash":5}'],
    ["не JSON", "{"],
  ])("B32–B34: повреждённая точка (%s) игнорируется без исключения, полная проверка сходится", (_name, raw) => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    putRaw(raw);
    expect(verifyJournal(uow)).toMatchObject({ ok: true, badOrigins: [], verifiedUpTo: { n1: 2 } });
  });

  it("B33: точка seq 1 с чужим hash → badOrigins firstBadSeq 1", () => {
    uow.run((tx) => appendEvent(tx, ev()));
    putRaw('{"seq":1,"hash":"' + "e".repeat(64) + '"}');
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 1 }] });
  });

  it("точка дальше длины журнала (seq 99 при 2 записях) → badOrigins firstBadSeq 99", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    putRaw('{"seq":99,"hash":"' + "a".repeat(64) + '"}');
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 99 }] });
  });

  it("точка в meta: инкрементальная проверка идёт от неё, старая порча видна только полной", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    expect(JSON.parse(st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='journal_verified_seq:n1'")!.value)).toEqual({ hash: lastHash(), seq: 3 });
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{}' WHERE origin_seq=1");
    expect(verifyJournal(uow)).toMatchObject({ ok: true });
    expect(verifyJournal(uow, { full: true })).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 1 }] });
  });

  it("инкрементальная проверка видит порчу новых записей", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{}' WHERE origin_seq=4");
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 4 }] });
  });

  it("N-9: точка с другим hash записи → badOrigins с firstBadSeq = point.seq", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET hash='" + "e".repeat(64) + "' WHERE origin_seq=3");
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }] });
    expect(verifyJournal(uow, { full: true })).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }] });
  });

  it("N-9: удалён хвост (точка без записи) → badOrigins, точка не понижается", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    st.port.run("DROP TRIGGER event_no_delete");
    st.port.run("DELETE FROM event WHERE origin_seq=3");
    const v = verifyJournal(uow, { full: true });
    expect(v).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }], points: [] });
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }] });
    expect(JSON.parse(st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='journal_verified_seq:n1'")!.value).seq).toBe(3);
  });

  it("N-10: подмена payload записи-точки при нетронутом hash видна и в инкрементальной проверке", () => {
    for (let i = 0; i < 3; i++) uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 10));
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{\"подмена\":1}' WHERE origin_seq=3");
    expect(verifyJournal(uow)).toMatchObject({ ok: false, badOrigins: [{ originNodeId: "n1", firstBadSeq: 3 }] });
  });

  it("saveJournalCheckpoints: точка растёт только вперёд, повтор не меняет updated_at (N-12)", () => {
    for (let i = 0; i < 2; i++) uow.run((tx) => appendEvent(tx, ev()));
    const p2 = verifyJournal(uow).points;
    uow.run((tx) => saveJournalCheckpoints(tx, p2, 10));
    uow.run((tx) => saveJournalCheckpoints(tx, p2, 20));
    expect(st.port.get("SELECT updated_at, created_at FROM meta WHERE key='journal_verified_seq:n1'")).toEqual({ updated_at: 10, created_at: 10 });
    uow.run((tx) => appendEvent(tx, ev()));
    uow.run((tx) => saveJournalCheckpoints(tx, verifyJournal(uow).points, 30));
    expect(st.port.get("SELECT updated_at FROM meta WHERE key='journal_verified_seq:n1'")).toEqual({ updated_at: 30 });
    uow.run((tx) => saveJournalCheckpoints(tx, p2, 40)); // понижение отвергнуто
    expect(JSON.parse(st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='journal_verified_seq:n1'")!.value).seq).toBe(3);
    expect(st.port.get("SELECT updated_at FROM meta WHERE key='journal_verified_seq:n1'")).toEqual({ updated_at: 30 });
  });
});

describe("(6) обязательные поля записи", () => {
  it.each([["", "пустой"], ["   ", "из пробелов"]])("correlation_id %s отвергается (%s)", (correlationId) => {
    const r = uow.run((tx) => appendEvent(tx, ev({ correlationId })));
    expect(!r.ok && r.error).toMatchObject({ code: "invalid_argument", reason: "correlation_id_required" });
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it("correlation_id отсутствует (undefined) → ошибка записи", () => {
    const bad = { ...ev(), correlationId: undefined } as unknown as EventInput;
    const r = uow.run((tx) => appendEvent(tx, bad));
    expect(!r.ok && r.error.reason).toBe("correlation_id_required");
  });

  it("id обязателен и origin_seq_invalid", () => {
    const noId = uow.run((tx) => appendEvent(tx, ev({ id: "" })));
    expect(!noId.ok && noId.error.reason).toBe("id_required");
    const noOrigin = uow.run((tx) => appendEvent(tx, ev({ originNodeId: " " })));
    expect(!noOrigin.ok && noOrigin.error.reason).toBe("origin_required");
    for (const originSeq of [0, -1, 1.5]) {
      const r = uow.run((tx) => appendEvent(tx, ev({ originSeq })));
      expect(!r.ok && r.error.reason).toBe("origin_seq_invalid");
    }
  });

  it("permission сохраняется каноническим JSON, без permission — NULL", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "with", permission: { right: "accept", scope: { task: "t1" } } })));
    uow.run((tx) => appendEvent(tx, ev({ id: "without" })));
    expect(st.port.get("SELECT permission_json FROM event WHERE id='with'")).toEqual({ permission_json: '{"right":"accept","scope":{"task":"t1"}}' });
    expect(st.port.get("SELECT permission_json FROM event WHERE id='without'")).toEqual({ permission_json: null });
  });

  it("D-7: разреженный массив в payload → payload_not_canonical, строки нет", () => {
    const r = uow.run((tx) => appendEvent(tx, ev({ payload: { list: new Array(2) } })));
    expect(!r.ok && r.error.reason).toBe("payload_not_canonical");
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    const c = uow.run((tx) => appendEvent(tx, ev({ payload: cyc })));
    expect(!c.ok && c.error.reason).toBe("payload_not_canonical");
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it("N-2: undefined в массиве payload → payload_not_canonical, в entityRefs → entity_refs_invalid, строки нет", () => {
    const inArray = uow.run((tx) => appendEvent(tx, ev({ payload: { list: [1, undefined] } })));
    expect(!inArray.ok && inArray.error.reason).toBe("payload_not_canonical");
    const inRefs = uow.run((tx) => appendEvent(tx, ev({ entityRefs: [undefined] as never })));
    expect(!inRefs.ok && inRefs.error.reason).toBe("entity_refs_invalid");
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it("N-2: payload {a: undefined, b: 1} сохраняется как {\"b\":1}, цепочка сходится", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "u", payload: { a: undefined, b: 1 } })));
    expect(st.port.get("SELECT payload_json FROM event WHERE id='u'")).toEqual({ payload_json: '{"b":1}' });
    expect(verifyChain(st.port, "n1")).toEqual({ ok: true });
  });

  it("действие и actor обязательны", () => {
    const noAction = uow.run((tx) => appendEvent(tx, ev({ action: "" })));
    expect(!noAction.ok && noAction.error.reason).toBe("action_required");
    const noActor = uow.run((tx) => appendEvent(tx, { ...ev(), actor: { kind: "user", id: "" } }));
    expect(!noActor.ok && noActor.error.reason).toBe("actor_required");
  });

  it("запись содержит actor, action, reason, correlation, causation, entity_refs", () => {
    uow.run((tx) => appendEvent(tx, ev({ id: "full", commandId: "cmd-1" })));
    expect(
      st.port.get("SELECT actor_json, action, reason, correlation_id, causation_id, entity_refs_json, command_id, created_by FROM event WHERE id='full'"),
    ).toEqual({
      actor_json: '{"id":"owner","kind":"user"}',
      action: "task.created",
      reason: "тест",
      correlation_id: "c1",
      causation_id: "k0",
      entity_refs_json: '[{"id":"t1","rev":1,"type":"task"}]',
      command_id: "cmd-1",
      created_by: "owner",
    });
  });

  it.each([
    ["не массив", "x"],
    ["без id", [{ type: "task", rev: 1 }]],
    ["пустой type", [{ type: "", id: "t", rev: 1 }]],
    ["rev не целое", [{ type: "task", id: "t", rev: 1.5 }]],
    ["rev отрицательный", [{ type: "task", id: "t", rev: -1 }]],
  ])("entity_refs: %s → entity_refs_invalid", (_n, entityRefs) => {
    const r = uow.run((tx) => appendEvent(tx, ev({ entityRefs: entityRefs as never })));
    expect(!r.ok && r.error.reason).toBe("entity_refs_invalid");
  });

  it("entity_refs: rev 0 и пустой список допустимы", () => {
    expect(uow.run((tx) => appendEvent(tx, ev({ entityRefs: [{ type: "task", id: "t", rev: 0 }] }))).ok).toBe(true);
    expect(uow.run((tx) => appendEvent(tx, ev({ entityRefs: [] }))).ok).toBe(true);
  });

  it("payload с Date отвергается, строка не создана", () => {
    const r = uow.run((tx) => appendEvent(tx, ev({ payload: { at: new Date(5) } })));
    expect(!r.ok && r.error.reason).toBe("payload_not_canonical");
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it.each(["observed", "reported", "reconciled", "inferred", "coalesced"] as const)("confidence %s допустим", (confidence) => {
    const r = uow.run((tx) => appendEvent(tx, ev({ confidence })));
    expect(r.ok).toBe(true);
  });

  it("confidence вне словаря отвергается кодом; схема тоже его не пропускает", () => {
    const r = uow.run((tx) => appendEvent(tx, ev({ confidence: "guessed" as never })));
    expect(!r.ok && r.error).toMatchObject({ code: "invalid_argument", reason: "confidence_invalid" });
    expect(() =>
      st.port.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES ('g', 'n1', 1, 1, 1, 'guessed', 'a', 'ok', 1, 1, 'x')"),
    ).toThrow(SqlConstraintError);
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });

  it("запись и событие в одной единице работы откатываются вместе", () => {
    st.port.run("INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES ('p', 'P', 1, 1, 1, 'x')");
    expect(() =>
      uow.run((tx) => {
        tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
        appendEvent(tx, ev());
        throw new Error("сбой");
      }),
    ).toThrow("сбой");
    expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "P", rev: 1 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
  });
});
