// P3A-04, проверки (3), (5), (6): единица работы.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { createUnitOfWork, InvalidHandlerError, TxClosedError, type Tx } from "./unit-of-work.ts";
import { SqlConstraintError, SqlReadOnlyError, TxAbortedError, type SqlReader } from "./sql-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS, KNOWN_SCHEMA_VERSION } from "./migrations/index.ts";
import { evaluateSchemaState } from "./safe-mode.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  st.port.run("CREATE TABLE thing (id TEXT PRIMARY KEY, name TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1)");
  st.port.run("CREATE TABLE journal (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT NOT NULL)");
  st.port.run("INSERT INTO thing (id, name, rev) VALUES ('a', 'один', 1)");
});
afterEach(() => st.close());

describe("UnitOfWork", () => {
  it("(3) UPDATE … WHERE id=? AND rev=? с устаревшей ревизией меняет 0 строк", () => {
    st.port.run("UPDATE thing SET name='два', rev=2 WHERE id='a'");
    const r = st.port.run("UPDATE thing SET name='три', rev=rev+1 WHERE id='a' AND rev=1");
    expect(r.changes).toBe(0);
  });

  it("(3) устаревший rev превращается в conflict, запись не применена", () => {
    const uow = createUnitOfWork(st.port, () => null);
    st.port.run("UPDATE thing SET name='два', rev=2 WHERE id='a'");
    const r = uow.run((tx) => tx.updateByRev({ table: "thing", key: { column: "id", value: "a" }, rev: 1, set: { name: "три" } }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("conflict");
      expect(r.error.message).toContain("устарела");
    }
    expect(st.port.get("SELECT name, rev FROM thing WHERE id='a'")).toEqual({ name: "два", rev: 2 });
  });

  it("актуальная ревизия: запись применена, rev вырос на 1", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => tx.updateByRev({ table: "thing", key: { column: "id", value: "a" }, rev: 1, set: { name: "три" } }));
    expect(r.ok).toBe(true);
    expect(st.port.get("SELECT name, rev FROM thing WHERE id='a'")).toEqual({ name: "три", rev: 2 });
  });

  it("конфликт откатывает и другие записи той же единицы", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('до конфликта')");
      tx.updateByRev({ table: "thing", key: { column: "id", value: "a" }, rev: 7, set: { name: "x" } });
    });
    expect(r.ok).toBe(false);
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
  });

  it("имена таблицы и колонок проверяются: инъекция отвергается", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) =>
      tx.updateByRev({ table: "thing; DROP TABLE thing", key: { column: "id", value: "a" }, rev: 1, set: { name: "x" } }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
    const r2 = uow.run((tx) => tx.updateByRev({ table: "thing", key: { column: "id", value: "a" }, rev: 1, set: { "rev": 5 } }));
    expect(r2.ok).toBe(false);
    expect(st.port.get("SELECT rev FROM thing WHERE id='a'")).toEqual({ rev: 1 });
  });

  it("(6) исключение внутри единицы откатывает доменную и журнальную записи и пробрасывается", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(() =>
      uow.run((tx) => {
        tx.run("INSERT INTO thing (id, name) VALUES ('b', 'домен')");
        tx.run("INSERT INTO journal (note) VALUES ('журнал')");
        throw new Error("сбой посреди единицы");
      }),
    ).toThrow("сбой посреди единицы");
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing WHERE id='b'")).toEqual({ n: 0 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
  });

  it("успешная единица фиксирует обе записи", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO thing (id, name) VALUES ('b', 'домен')");
      tx.run("INSERT INTO journal (note) VALUES ('журнал')");
      return 42;
    });
    expect(r).toEqual({ ok: true, value: 42 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 1 });
  });

  it("нарушение ограничения — результат constraint_violation, единица откатана", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('первая')");
      tx.run("INSERT INTO thing (id, name) VALUES ('a', 'дубль')");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("constraint_violation");
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
  });

  it("(5) безопасный режим: запись отклонена с кодом safe_mode, чтение работает", () => {
    const uow = createUnitOfWork(st.port, () => "schema_too_new");
    const w = uow.run((tx) => tx.run("INSERT INTO journal (note) VALUES ('x')"));
    expect(w.ok).toBe(false);
    if (!w.ok) {
      expect(w.error.code).toBe("safe_mode");
      expect(w.error.reason).toBe("schema_too_new");
      expect(w.error.message).toContain("новее");
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
    expect(uow.read((r) => r.get("SELECT name FROM thing WHERE id='a'"))).toEqual({ name: "один" });
  });
});

describe("UnitOfWork: граница единицы (D3, D4)", () => {
  it("D3: объект транзакции после завершения run не пишет и не читает — TxClosedError, строка не появилась", () => {
    const uow = createUnitOfWork(st.port, () => null);
    let leaked: Tx | undefined;
    expect(uow.run((tx) => { leaked = tx; }).ok).toBe(true);
    expect(() => leaked?.run("INSERT INTO thing (id, name) VALUES ('leak', 'x')")).toThrow(TxClosedError);
    expect(() => leaked?.get("SELECT 1")).toThrow(TxClosedError);
    expect(() => leaked?.updateByRev({ table: "thing", key: { column: "id", value: "a" }, rev: 1, set: { name: "x" } })).toThrow(TxClosedError);
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing WHERE id='leak'")).toEqual({ n: 0 });
  });

  it("D3: объект транзакции закрыт и после отката по исключению, и после конфликта", () => {
    const uow = createUnitOfWork(st.port, () => null);
    let leaked: Tx | undefined;
    expect(() => uow.run((tx) => { leaked = tx; throw new Error("сбой"); })).toThrow("сбой");
    expect(() => leaked?.run("INSERT INTO thing (id, name) VALUES ('leak', 'x')")).toThrow(TxClosedError);
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing WHERE id='leak'")).toEqual({ n: 0 });
  });

  it("асинхронный обработчик отвергается с откатом: транзакция не может пережить run", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO thing (id, name) VALUES ('b', 'x')");
      return Promise.resolve(1);
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing WHERE id='b'")).toEqual({ n: 0 });
  });

  it("D4: read не допускает запись, в том числе INSERT … RETURNING", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(() => uow.read((r) => r.get("INSERT INTO thing (id, name) VALUES ('w', 'x') RETURNING id"))).toThrow(SqlReadOnlyError);
    expect(() => uow.read((r) => r.all("UPDATE thing SET name='z' RETURNING id"))).toThrow(SqlReadOnlyError);
    expect(() => uow.read((r) => r.get("WITH x AS (SELECT 1) INSERT INTO thing (id, name) VALUES ('w', 'x') RETURNING id"))).toThrow(SqlReadOnlyError);
    expect(() => uow.read((r) => r.get("PRAGMA query_only = 0"))).toThrow(SqlReadOnlyError);
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing")).toEqual({ n: 1 });
    expect(st.port.get("SELECT name FROM thing WHERE id='a'")).toEqual({ name: "один" });
  });

  it("m28: законный WITH … SELECT (и комментарий перед ним) в режиме чтения проходит", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(uow.read((r) => r.get("WITH x AS (SELECT 1 AS n) SELECT n FROM x"))).toEqual({ n: 1 });
    expect(uow.read((r) => r.get("-- чтение\n SELECT name FROM thing WHERE id='a'"))).toEqual({ name: "один" });
    expect(uow.read((r) => r.all("/* блок */ select id from thing"))).toEqual([{ id: "a" }]);
  });

  it("N-02: читатель, сохранённый после read, закрыт: запись отвергнута (в том числе в безопасном режиме)", () => {
    for (const mode of [null, "schema_too_new" as const]) {
      const uow = createUnitOfWork(st.port, () => mode);
      let leaked: SqlReader | undefined;
      uow.read((r) => { leaked = r; });
      expect(() => leaked?.get("WITH x AS (SELECT 1) INSERT INTO thing (id, name) VALUES ('leak', 'x') RETURNING id")).toThrow(TxClosedError);
      expect(() => leaked?.all("SELECT 1")).toThrow(TxClosedError);
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing WHERE id='leak'")).toEqual({ n: 0 });
  });

  it("N-02: читатель закрыт и после исключения внутри read", () => {
    const uow = createUnitOfWork(st.port, () => null);
    let leaked: SqlReader | undefined;
    expect(() => uow.read((r) => { leaked = r; throw new Error("в read"); })).toThrow("в read");
    expect(() => leaked?.get("SELECT 1")).toThrow(TxClosedError);
  });

  it("N-02: read с асинхронным обработчиком отвергается", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(() => uow.read(() => Promise.resolve(1))).toThrow(InvalidHandlerError);
    expect(uow.run((tx) => tx.run("INSERT INTO thing (id, name) VALUES ('b', 'x')")).ok).toBe(true);
  });

  it("D4: после read обычная запись работает (режим только чтения снят)", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(uow.read((r) => r.get("SELECT name FROM thing WHERE id='a'"))).toEqual({ name: "один" });
    expect(() => uow.read(() => { throw new Error("в read"); })).toThrow("в read");
    expect(uow.run((tx) => tx.run("INSERT INTO thing (id, name) VALUES ('b', 'x')")).ok).toBe(true);
  });

  it("D4: в безопасном режиме запись через read тоже невозможна", () => {
    const uow = createUnitOfWork(st.port, () => "schema_too_new");
    expect(() => uow.read((r) => r.get("INSERT INTO thing (id, name) VALUES ('w', 'x') RETURNING id"))).toThrow(SqlReadOnlyError);
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing")).toEqual({ n: 1 });
  });
});

describe("UnitOfWork на реальной схеме 0001", () => {
  let real: TestStorage;
  beforeEach(() => {
    real = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: real.port, host: real.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  });
  afterEach(() => real.close());
  const audit = "created_at, updated_at, created_by";
  const taskSql = `INSERT INTO task (id, campaign_id, project_id, title, phase, availability, ${audit}) VALUES ('t1','c1','p1','Задача','inbox','runnable',1,1,'u')`;
  const eventSql = `INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, ${audit}) VALUES ('v1','n1',1,1,1,'observed','task.create','ok',1,1,'u')`;

  it("R-06: meta.schema_version=99 → единица работы отказывает safe_mode, чтение работает", () => {
    real.port.run("UPDATE meta SET value='99' WHERE key='schema_version'");
    const uow = createUnitOfWork(real.port, () => evaluateSchemaState(real.port, KNOWN_SCHEMA_VERSION).reason ?? null);
    const w = uow.run((tx) => tx.run(taskSql));
    expect(w.ok).toBe(false);
    if (!w.ok) expect([w.error.code, w.error.reason]).toEqual(["safe_mode", "schema_too_new"]);
    expect(uow.read((r) => r.get("SELECT COUNT(*) AS n FROM task"))).toEqual({ n: 0 });
  });

  it("R-11: исключение после доменной и журнальной записи откатывает обе (task + event)", () => {
    const uow = createUnitOfWork(real.port, () => null);
    expect(() => uow.run((tx) => { tx.run(taskSql); tx.run(eventSql); throw new Error("сбой"); })).toThrow("сбой");
    expect(real.port.get("SELECT (SELECT COUNT(*) FROM task) AS t, (SELECT COUNT(*) FROM event) AS e")).toEqual({ t: 0, e: 0 });
    expect(uow.run((tx) => { tx.run(taskSql); tx.run(eventSql); }).ok).toBe(true);
    expect(real.port.get("SELECT (SELECT COUNT(*) FROM task) AS t, (SELECT COUNT(*) FROM event) AS e")).toEqual({ t: 1, e: 1 });
  });
});

describe("P-02: автоматический откат SQLite не подменяет исходную ошибку", () => {
  it("INSERT OR ROLLBACK с дублем → constraint_violation, база пригодна для следующей единицы", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('до')");
      tx.run("INSERT OR ROLLBACK INTO thing (id, name) VALUES ('a', 'дубль')");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("constraint_violation");
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
    expect(uow.run((tx) => tx.run("INSERT INTO journal (note) VALUES ('после')")).ok).toBe(true);
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 1 });
  });

  it("то же во вложенной транзакции порта", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('внешняя')");
      st.port.transaction(() => tx.run("INSERT OR ROLLBACK INTO thing (id, name) VALUES ('a', 'дубль')"));
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("constraint_violation");
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
  });
});

describe("R-2: транзакция снята SQLite, обработчик перехватил ошибку и продолжил писать", () => {
  const swallow = (fn: () => unknown): void => { try { fn(); } catch { /* перехвачено намеренно */ } };
  const journalCount = () => st.port.get("SELECT COUNT(*) AS n FROM journal");

  it("запись после перехваченного автоотката: Result с transaction_aborted, не исключение; строк нет; следующая единица пишет", () => {
    const uow = createUnitOfWork(st.port, () => null);
    let r: ReturnType<typeof uow.run<void>> | undefined;
    expect(() => {
      r = uow.run((tx) => {
        tx.run("INSERT INTO journal (note) VALUES ('до')");
        try {
          tx.run("INSERT OR ROLLBACK INTO thing (id, name) VALUES ('a', 'дубль')");
        } catch (e) {
          expect(e).toBeInstanceOf(SqlConstraintError);
        }
        tx.run("INSERT INTO journal (note) VALUES ('после')");
      });
    }).not.toThrow();
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.error.code).toBe("transaction_aborted");
    expect(journalCount()).toEqual({ n: 0 });
    expect(uow.run((tx) => tx.run("INSERT INTO journal (note) VALUES ('следующая')")).ok).toBe(true);
    expect(journalCount()).toEqual({ n: 1 });
  });

  it("обработчик проглотил и отказ записи, и вернул значение: всё равно transaction_aborted, строк нет", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      swallow(() => tx.run("INSERT OR ROLLBACK INTO thing (id, name) VALUES ('a', 'дубль')"));
      swallow(() => tx.run("INSERT INTO journal (note) VALUES ('после')"));
      return 42;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("transaction_aborted");
      expect(r.error.message).toContain("изменения не сохранены");
    }
    expect(journalCount()).toEqual({ n: 0 });
  });

  it("то же во вложенной транзакции порта и при чтении после автоотката", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('внешняя')");
      swallow(() => st.port.transaction(() => tx.run("INSERT OR ROLLBACK INTO thing (id, name) VALUES ('a', 'дубль')")));
      tx.all("SELECT 1 AS x");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("transaction_aborted");
    expect(journalCount()).toEqual({ n: 0 });
  });

  it("обычный откат исключением вызывающего по-прежнему пробрасывает его и не даёт transaction_aborted", () => {
    const uow = createUnitOfWork(st.port, () => null);
    expect(() => uow.run((tx) => { tx.run("INSERT INTO journal (note) VALUES ('x')"); throw new Error("мой сбой"); })).toThrow("мой сбой");
    expect(journalCount()).toEqual({ n: 0 });
  });
});

describe("F-1: операторы управления транзакцией внутри единицы работы", () => {
  const journalCount = () => st.port.get("SELECT COUNT(*) AS n FROM journal");
  for (const sql of ["COMMIT", "commit", "END", "ROLLBACK", "BEGIN", "BEGIN IMMEDIATE", "SAVEPOINT x", "RELEASE x", "  /* c */ -- c\n COMMIT"]) {
    it(`«${sql.replace(/\n/g, "\\n")}» через tx отвергается: invalid_argument, единица откатана, строк 0`, () => {
      const uow = createUnitOfWork(st.port, () => null);
      const r = uow.run((tx) => {
        tx.run("INSERT INTO journal (note) VALUES ('до')");
        tx.run(sql);
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("invalid_argument");
      expect(journalCount()).toEqual({ n: 0 });
      expect(uow.run((tx) => tx.run("INSERT INTO journal (note) VALUES ('после')")).ok).toBe(true);
      expect(journalCount()).toEqual({ n: 1 });
    });
  }
  it("обычные операторы, в названиях которых есть эти слова, допустимы", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('commit')");
      return tx.get("SELECT note AS beginning FROM journal WHERE note = 'commit'");
    });
    expect(r).toEqual({ ok: true, value: { beginning: "commit" } });
  });
});

describe("F-5: RAISE(ROLLBACK) из триггера", () => {
  it("перехваченная ошибка и запись после неё → transaction_aborted, строк 0; следующая единица пишет", () => {
    st.port.run("CREATE TRIGGER thing_rb BEFORE INSERT ON thing WHEN new.name = 'rb' BEGIN SELECT RAISE(ROLLBACK, 'откат триггером'); END");
    const uow = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      tx.run("INSERT INTO journal (note) VALUES ('до')");
      try { tx.run("INSERT INTO thing (id, name) VALUES ('z', 'rb')"); } catch (e) { expect(e).toBeInstanceOf(SqlConstraintError); }
      tx.run("INSERT INTO journal (note) VALUES ('после')");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("transaction_aborted");
    expect(st.port.get("SELECT COUNT(*) AS n FROM journal")).toEqual({ n: 0 });
    expect(uow.run((tx) => tx.run("INSERT INTO journal (note) VALUES ('следующая')")).ok).toBe(true);
  });
});

describe("M12: TxAbortedError", () => {
  it("имя, код и сообщение", () => {
    const e = new TxAbortedError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("TxAbortedError");
    expect(e.code).toBe("transaction_aborted");
    expect(e.message).toBe("Транзакция снята базой данных: продолжать работу внутри неё нельзя, изменения не сохранены.");
  });
});
