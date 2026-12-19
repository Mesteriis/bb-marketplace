// Контрактный набор SqlPort/MigrationHost (P3A-04, P-03 ревью T109). Параметризован фабрикой: тестовый порт запускает его
// в tests/sqlite-port-contract.test.ts, адаптер P3C-04 — на двойнике хоста. Ожидания — литералы.
import { describe, expect, it } from "vitest";
import {
  SqlConstraintError, SqlReadOnlyError, TxAbortedError, type SqlPort,
} from "../../src/core/storage/sql-port.ts";
import { MigrationHostRejected, type MigrationHost } from "../../src/core/storage/migrate.ts";

export interface PortUnderTest {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  /** Закрывает хранилище; сообщает, пришлось ли откатывать открытую транзакцию. */
  close(): { readonly rolledBack: boolean };
}

export function sqlPortContract(name: string, create: () => PortUnderTest): void {
  describe(`контракт SqlPort/MigrationHost: ${name}`, () => {
    const setup = () => {
      const s = create();
      s.port.run("CREATE TABLE t (id TEXT PRIMARY KEY, v TEXT)");
      return s;
    };
    const ids = (s: PortUnderTest) => s.port.all<{ id: string }>("SELECT id FROM t ORDER BY id").map((r) => r.id);

    it("транзакция: успех фиксирует, исключение откатывает и пробрасывается", () => {
      const s = setup();
      s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('a')"));
      expect(() => s.port.transaction(() => { s.port.run("INSERT INTO t (id) VALUES ('b')"); throw new Error("сбой"); })).toThrow("сбой");
      expect(ids(s)).toEqual(["a"]);
      s.close();
    });

    it("вложенный откат: внутренняя ошибка откатывает только своё, внешняя запись сохраняется", () => {
      const s = setup();
      s.port.transaction(() => {
        s.port.run("INSERT INTO t (id) VALUES ('outer')");
        expect(() => s.port.transaction(() => { s.port.run("INSERT INTO t (id) VALUES ('inner')"); throw new Error("внутри"); })).toThrow("внутри");
        s.port.run("INSERT INTO t (id) VALUES ('outer2')");
      });
      expect(ids(s)).toEqual(["outer", "outer2"]);
      s.close();
    });

    it("вложенный успех и откат внешней: внешняя ошибка снимает всё, и внутреннее тоже", () => {
      const s = setup();
      expect(() =>
        s.port.transaction(() => {
          s.port.run("INSERT INTO t (id) VALUES ('outer')");
          s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('inner')"));
          throw new Error("снаружи");
        }),
      ).toThrow("снаружи");
      expect(ids(s)).toEqual([]);
      s.close();
    });

    it("после отката порт пригоден для следующей транзакции", () => {
      const s = setup();
      expect(() => s.port.transaction(() => { throw new Error("x"); })).toThrow("x");
      s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('a')"));
      expect(ids(s)).toEqual(["a"]);
      s.close();
    });

    it("автоматический откат SQLite (INSERT OR ROLLBACK) сохраняет исходную ошибку, на любой глубине", () => {
      const s = setup();
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(() => s.port.transaction(() => s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')"))).toThrow(SqlConstraintError);
      expect(() =>
        s.port.transaction(() => { s.port.transaction(() => s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')")); }),
      ).toThrow(SqlConstraintError);
      s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('b')"));
      expect(ids(s)).toEqual(["a", "b"]);
      s.close();
    });

    it("нарушение ограничения (UNIQUE, CHECK, RAISE(ABORT) триггера) — SqlConstraintError", () => {
      const s = setup();
      s.port.run("CREATE TABLE c (n INTEGER CHECK (n > 0))");
      s.port.run("CREATE TRIGGER t_no_del BEFORE DELETE ON t BEGIN SELECT RAISE(ABORT, 'нельзя'); END");
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(() => s.port.run("INSERT INTO t (id) VALUES ('a')")).toThrow(SqlConstraintError);
      expect(() => s.port.run("INSERT INTO c (n) VALUES (0)")).toThrow(SqlConstraintError);
      expect(() => s.port.run("DELETE FROM t WHERE id='a'")).toThrow(SqlConstraintError);
      s.close();
    });

    it("запись при query_only — SqlReadOnlyError", () => {
      const s = setup();
      s.port.run("PRAGMA query_only = 1");
      expect(() => s.port.run("INSERT INTO t (id) VALUES ('a')")).toThrow(SqlReadOnlyError);
      s.port.run("PRAGMA query_only = 0");
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(ids(s)).toEqual(["a"]);
      s.close();
    });

    it("run возвращает число изменённых строк и rowid", () => {
      const s = setup();
      expect(s.port.run("INSERT INTO t (id, v) VALUES ('a', 'x')").changes).toBe(1);
      expect(s.port.run("UPDATE t SET v='y' WHERE id='nope'").changes).toBe(0);
      expect(s.port.run("UPDATE t SET v='y' WHERE id='a'").changes).toBe(1);
      expect(s.port.get("SELECT v FROM t WHERE id='a'")).toEqual({ v: "y" });
      expect(s.port.get("SELECT v FROM t WHERE id='zz'")).toBeUndefined();
      s.close();
    });

    it("close при открытой транзакции откатывает её и сообщает об этом; без транзакции и повторный — нет", () => {
      const open = setup();
      let report: { rolledBack: boolean } | undefined;
      // Коммит закрытой базы падает: единица работы не может завершиться успехом после close.
      expect(() =>
        open.port.transaction(() => {
          open.port.run("INSERT INTO t (id) VALUES ('a')");
          report = open.close();
        }),
      ).toThrow();
      expect(report).toEqual({ rolledBack: true });
      const idle = setup();
      expect(idle.close()).toEqual({ rolledBack: false });
      expect(idle.close()).toEqual({ rolledBack: false });
    });

    it("MigrationHost: apply применяет, appliedCount считает, повтор идемпотентен", () => {
      const s = create();
      expect(s.host.appliedCount()).toBe(0);
      s.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)"]);
      expect(s.host.appliedCount()).toBe(2);
      s.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)"]);
      expect(s.host.appliedCount()).toBe(2);
      s.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)", "CREATE TABLE m3 (x TEXT)"]);
      expect(s.host.appliedCount()).toBe(3);
      s.close();
    });

    it("MigrationHost: изменённый оператор — MigrationHostRejected(modified); упавший — failed без частичного применения", () => {
      const s = create();
      s.host.apply(["CREATE TABLE m1 (x TEXT)"]);
      try {
        s.host.apply(["CREATE TABLE m1 (x TEXT, y TEXT)"]);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(MigrationHostRejected);
        expect((e as MigrationHostRejected).kind).toBe("modified");
      }
      try {
        s.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)", "CREATE TABLE m2 (x TEXT)"]);
        expect.unreachable();
      } catch (e) {
        expect((e as MigrationHostRejected).kind).toBe("failed");
      }
      expect(s.host.appliedCount()).toBe(1);
      expect(s.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='m2'")).toEqual({ n: 0 });
      s.close();
    });

    // R-1 (T117): отказ «оператор из нескольких инструкций» — правило ядра (`verifyMigrationLock`, `multi_statement`), а не хоста:
    // настоящий хост и двойник SDK принимают такой оператор (`database.exec`). Набор этого от адаптера не требует;
    // строгое поведение тестового хоста проверяет tests/sqlite-port-contract.test.ts.

    // P3C-04f (T235 Z-01, T234 D-02): отказ самого оператора COMMIT (отложенный внешний ключ) — всегда TxAbortedError
    // (C-STO-1, ADR-0006 §1), а не сохраняемый SqlConstraintError; отказ оператора внутри транзакции остаётся SqlConstraintError.
    const deferredSetup = () => {
      const s = setup();
      s.port.run("PRAGMA foreign_keys = ON");
      s.port.run("CREATE TABLE par (id TEXT PRIMARY KEY)");
      s.port.run("CREATE TABLE chi (id TEXT PRIMARY KEY, pid TEXT REFERENCES par(id) DEFERRABLE INITIALLY DEFERRED)");
      return s;
    };
    const thrown = (fn: () => unknown): unknown => { try { fn(); } catch (e) { return e; } return undefined; };

    it("P3C-04f: отложенный внешний ключ, провалившийся при COMMIT, — TxAbortedError; запись откатана, порт пригоден, повтор после появления родителя проходит", () => {
      const s = deferredSetup();
      const err = thrown(() => s.port.transaction(() => s.port.run("INSERT INTO chi (id, pid) VALUES ('c1', 'p1')")));
      expect(err).toBeInstanceOf(TxAbortedError);
      expect((err as TxAbortedError).code).toBe("transaction_aborted");
      expect(err).not.toBeInstanceOf(SqlConstraintError);
      expect(s.port.get("SELECT COUNT(*) AS n FROM chi")).toEqual({ n: 0 });
      s.port.run("INSERT INTO par (id) VALUES ('p1')");
      s.port.transaction(() => s.port.run("INSERT INTO chi (id, pid) VALUES ('c1', 'p1')"));
      expect(s.port.get("SELECT COUNT(*) AS n FROM chi")).toEqual({ n: 1 });
      s.close();
    });

    it("P3C-04f: отказ оператора внутри транзакции (не COMMIT) остаётся SqlConstraintError; вложенный RELEASE не меняет вида отказа", () => {
      const s = deferredSetup();
      s.port.run("INSERT INTO par (id) VALUES ('p1')");
      s.port.run("INSERT INTO chi (id, pid) VALUES ('c0', 'p1')");
      const inner = thrown(() => s.port.transaction(() => s.port.run("INSERT INTO chi (id, pid) VALUES ('c0', 'p1')")));
      expect(inner).toBeInstanceOf(SqlConstraintError);
      // Отказ фиксации внешней транзакции при успешном вложенном RELEASE — TxAbortedError.
      const outer = thrown(() => s.port.transaction(() => {
        s.port.transaction(() => s.port.run("INSERT INTO chi (id, pid) VALUES ('c2', 'нет')"));
      }));
      expect(outer).toBeInstanceOf(TxAbortedError);
      expect(s.port.get("SELECT COUNT(*) AS n FROM chi")).toEqual({ n: 1 });
      s.close();
    });

    it("R-2: ошибка, после которой SQLite сам откатил транзакцию, перехвачена и запись продолжена — отказ TxAbortedError, запись не фиксируется", () => {
      const s = setup();
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(() =>
        s.port.transaction(() => {
          try {
            s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')");
          } catch (e) {
            expect(e).toBeInstanceOf(SqlConstraintError);
          }
          s.port.run("INSERT INTO t (id) VALUES ('o2')");
        }),
      ).toThrow(TxAbortedError);
      expect(ids(s)).toEqual(["a"]);
      s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('b')"));
      expect(ids(s)).toEqual(["a", "b"]);
      s.close();
    });

    it("R-2: после снятия транзакции отказывают и get/all, и новая вложенная транзакция; на любой глубине", () => {
      const s = setup();
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      const swallow = (fn: () => unknown): unknown => { try { return fn(); } catch (e) { return e; } };
      expect(() => s.port.transaction(() => {
        s.port.transaction(() => {
          swallow(() => s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')"));
          expect(swallow(() => s.port.get("SELECT 1 AS x"))).toBeInstanceOf(TxAbortedError);
          expect(swallow(() => s.port.all("SELECT 1 AS x"))).toBeInstanceOf(TxAbortedError);
          expect(swallow(() => s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('o3')")))).toBeInstanceOf(TxAbortedError);
        });
      })).toThrow(TxAbortedError);
      expect(ids(s)).toEqual(["a"]);
      s.close();
    });

    it("R-2: обработчик проглотил отказ и вернулся нормально — завершение единицы всё равно TxAbortedError, строк нет", () => {
      const s = setup();
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(() =>
        s.port.transaction(() => {
          try { s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')"); } catch { /* перехвачено */ }
          try { s.port.run("INSERT INTO t (id) VALUES ('o2')"); } catch { /* перехвачено */ }
        }),
      ).toThrow(TxAbortedError);
      expect(() =>
        s.port.transaction(() => {
          s.port.run("INSERT INTO t (id) VALUES ('o4')");
          s.port.transaction(() => {
            try { s.port.run("INSERT OR ROLLBACK INTO t (id) VALUES ('a')"); } catch { /* перехвачено */ }
          });
        }),
      ).toThrow(TxAbortedError);
      expect(ids(s)).toEqual(["a"]);
      s.close();
    });

    it("F-5: RAISE(ROLLBACK) из триггера, ошибка перехвачена, запись продолжена — TxAbortedError, запись не фиксируется", () => {
      const s = setup();
      s.port.run("CREATE TRIGGER t_rb BEFORE INSERT ON t WHEN new.id = 'rb' BEGIN SELECT RAISE(ROLLBACK, 'откат триггером'); END");
      s.port.run("INSERT INTO t (id) VALUES ('a')");
      expect(() =>
        s.port.transaction(() => {
          s.port.run("INSERT INTO t (id) VALUES ('o1')");
          try { s.port.run("INSERT INTO t (id) VALUES ('rb')"); } catch (e) { expect(e).toBeInstanceOf(SqlConstraintError); }
          s.port.run("INSERT INTO t (id) VALUES ('o2')");
        }),
      ).toThrow(TxAbortedError);
      expect(ids(s)).toEqual(["a"]);
      s.port.transaction(() => s.port.run("INSERT INTO t (id) VALUES ('b')"));
      expect(ids(s)).toEqual(["a", "b"]);
      s.close();
    });

    it("R-3: отложенный внешний ключ нарушен на COMMIT — TxAbortedError (P3C-04f: было SqlConstraintError), следующая транзакция работает, строк нет", () => {
      const s = setup();
      s.port.run("PRAGMA foreign_keys = ON");
      s.port.run("CREATE TABLE p (id TEXT PRIMARY KEY)");
      s.port.run("CREATE TABLE ch (id TEXT PRIMARY KEY, pid TEXT REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED)");
      expect(() => s.port.transaction(() => s.port.run("INSERT INTO ch (id, pid) VALUES ('c', 'нет')"))).toThrow(TxAbortedError);
      expect(s.port.get("SELECT COUNT(*) AS n FROM ch")).toEqual({ n: 0 });
      s.port.transaction(() => {
        s.port.run("INSERT INTO p (id) VALUES ('p1')");
        s.port.run("INSERT INTO ch (id, pid) VALUES ('c', 'p1')");
      });
      expect(s.port.get("SELECT COUNT(*) AS n FROM ch")).toEqual({ n: 1 });
      s.close();
    });
  });
}
