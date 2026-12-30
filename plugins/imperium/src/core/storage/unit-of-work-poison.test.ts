// P3A-06: закрытие обхода операторов управления транзакцией (N-1, N-2) и «отравление» единицы работы (P3A-05 N-3).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { SqlReadOnlyError } from "./sql-port.ts";
import { createUnitOfWork, InvalidArgument, openUnitCount, type UnitOfWork } from "./unit-of-work.ts";
import { appendEvent, type EventInput } from "./journal.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  st.port.run("INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES ('p', 'P', 1, 1, 1, 'x')");
});
afterEach(() => st.close());

const good: EventInput = {
  id: "e1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "user", id: "owner" },
  action: "project.renamed", correlationId: "c1", entityRefs: [{ type: "project", id: "p", rev: 2 }], result: "ok",
};
type TxArg = Parameters<Parameters<UnitOfWork["run"]>[0]>[0];
const rename = (tx: TxArg) => tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
const untouched = () => {
  expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "P", rev: 1 });
  expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
};

describe("N-1: ведущие «;» не обходят запрет операторов управления транзакцией", () => {
  it.each([";COMMIT", " ; ROLLBACK", ";;  BEGIN", "; /* c */ -- x\nEND", ";SAVEPOINT s", ";RELEASE s"])("run(%j) → invalid_argument, строк 0", (sql) => {
    const r = uow.run((tx) => {
      rename(tx);
      tx.run(sql);
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });
});

describe("N-2: get и all тоже отвергают операторы управления транзакцией", () => {
  it('tx.get("COMMIT") → invalid_argument, строк 0', () => {
    const r = uow.run((tx) => {
      rename(tx);
      tx.get("COMMIT");
    });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });
  it('tx.all("ROLLBACK") и tx.all(";COMMIT") → invalid_argument, строк 0', () => {
    for (const sql of ["ROLLBACK", ";COMMIT"]) {
      const r = uow.run((tx) => {
        rename(tx);
        tx.all(sql);
      });
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      untouched();
    }
  });
});

describe("отравление единицы: проглоченный отказ не фиксирует остальное", () => {
  it("перехваченный отказ appendEvent → {ok:false}, домена и события нет", () => {
    const r = uow.run((tx) => {
      rename(tx);
      try {
        appendEvent(tx, { ...good, correlationId: "" });
      } catch {
        /* проглочено */
      }
      return "done";
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe("correlation_id_required");
    untouched();
  });
  it("проигнорированный Result вложенной run отравляет внешнюю единицу", () => {
    const r = uow.run((tx) => {
      rename(tx);
      uow.run((inner) => appendEvent(inner, { ...good, actor: { kind: "user", id: "" } }));
      return "done";
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.reason).toBe("actor_required");
    untouched();
  });
  it("перехваченный отказ управляющего оператора тоже отравляет", () => {
    const r = uow.run((tx) => {
      rename(tx);
      try {
        tx.run("COMMIT");
      } catch {
        /* проглочено */
      }
    });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });
  it("без отказа единица фиксируется (контроль)", () => {
    const r = uow.run((tx) => {
      rename(tx);
      return appendEvent(tx, good);
    });
    expect(r).toEqual({ ok: true, value: { id: "e1", originSeq: 1, duplicate: false } });
  });
  it("отравление не переходит на следующую единицу", () => {
    const first = uow.run((tx) => {
      try {
        appendEvent(tx, { ...good, id: "" });
      } catch {
        /* проглочено */
      }
    });
    expect(first.ok).toBe(false);
    const r = uow.run((tx) => rename(tx));
    expect(r.ok).toBe(true);
  });
  it("InvalidArgument вне единицы работы никого не отравляет", () => {
    void new InvalidArgument("вне единицы");
    const r = uow.run((tx) => rename(tx));
    expect(r.ok).toBe(true);
  });
});

describe("R-01: отравление ограничено единицами своей базы, стек открытых единиц чист", () => {
  let st2: TestStorage;
  let uow2: UnitOfWork;
  beforeEach(() => {
    st2 = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st2.port, host: st2.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    uow2 = createUnitOfWork(st2.port, () => null);
    st2.port.run("INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES ('p', 'P', 1, 1, 1, 'x')");
  });
  afterEach(() => st2.close());

  it("отказ во вложенной run ДРУГОЙ базы не откатывает внешнюю единицу первой базы", () => {
    const r = uow.run((tx) => {
      rename(tx);
      const inner = uow2.run((tx2) => appendEvent(tx2, { ...good, correlationId: "" }));
      expect(!inner.ok && inner.error.reason).toBe("correlation_id_required");
      return "ok";
    });
    expect(r.ok).toBe(true);
    expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "Q", rev: 2 });
    expect(st2.port.get("SELECT name, rev FROM project")).toEqual({ name: "P", rev: 1 });
  });

  it("отказ в единице второй базы откатывает вторую, а первая после этого пишет", () => {
    const bad = uow2.run((tx2) => {
      tx2.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
      try {
        appendEvent(tx2, { ...good, actor: { kind: "user", id: "" } });
      } catch {
        /* проглочено */
      }
    });
    expect(!bad.ok && bad.error.reason).toBe("actor_required");
    expect(st2.port.get("SELECT name FROM project")).toEqual({ name: "P" });
    expect(uow.run((tx) => rename(tx)).ok).toBe(true);
  });

  it("вложенная единица ТОЙ ЖЕ базы по-прежнему отравляет внешнюю", () => {
    const sameBase = createUnitOfWork(st.port, () => null);
    const r = uow.run((tx) => {
      rename(tx);
      sameBase.run((inner) => appendEvent(inner, { ...good, correlationId: "" }));
    });
    expect(!r.ok && r.error.reason).toBe("correlation_id_required");
    untouched();
  });

  it("после отказа и выхода следующая единица той же базы пишет", () => {
    expect(uow.run((tx) => appendEvent(tx, { ...good, id: "" })).ok).toBe(false);
    expect(uow.run((tx) => rename(tx)).ok).toBe(true);
  });

  it("контракт: созданный, но не брошенный InvalidArgument внутри run отравляет открытые единицы своей базы", () => {
    const r = uow.run((tx) => {
      rename(tx);
      void new InvalidArgument("создан ради текста", "created_only");
    });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe("created_only");
    untouched();
  });

  it("стек открытых единиц пуст после 1000 единиц (успех, отказ, исключение, конфликт) и внутри единицы равен 1", () => {
    expect(openUnitCount()).toBe(0);
    let inside = -1;
    for (let i = 0; i < 250; i++) {
      uow.run(() => {
        inside = openUnitCount();
      });
      uow.run((tx) => appendEvent(tx, { ...good, id: "" }));
      try {
        uow.run(() => {
          throw new Error("сбой обработчика");
        });
      } catch {
        /* ожидаемо */
      }
      uow.run((tx) => tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 99, set: { name: "Z" } }));
    }
    expect(inside).toBe(1);
    expect(openUnitCount()).toBe(0);
  });
});

describe("P3A-06b: PRAGMA в Tx.run/get/all запрещены", () => {
  it.each([
    "PRAGMA defer_foreign_keys = ON",
    " ; pragma foreign_keys=OFF",
    "PRAGMA foreign_keys",
    "/* c */ -- x\nPragma table_info(project)",
  ])("run(%j) → invalid_argument, строк 0", (sql) => {
    const r = uow.run((tx) => {
      rename(tx);
      tx.run(sql);
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });

  it.each(["get", "all"] as const)("%s(PRAGMA …) в единице записи → invalid_argument", (m) => {
    const r = uow.run((tx) => {
      rename(tx);
      tx[m]("PRAGMA defer_foreign_keys = ON");
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });

  it("перехваченный отказ PRAGMA отравляет единицу: запись откатана", () => {
    const r = uow.run((tx) => {
      rename(tx);
      try { tx.run("PRAGMA defer_foreign_keys = ON"); } catch { /* проглочен */ }
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    untouched();
  });

  it("имя, начинающееся с pragma, но не оператор PRAGMA, не отвергается ядром", () => {
    const r = uow.run((tx) => tx.get("SELECT 1 AS pragma_x"));
    expect(r.ok).toBe(true);
  });

  it("read: PRAGMA table_info остаётся недопустимым (только SELECT/WITH)", () => {
    expect(() => uow.read((rd) => rd.all("PRAGMA table_info(project)"))).toThrow(SqlReadOnlyError);
  });
});

describe("P3A-06b (возврат T331): обходы запрета PRAGMA", () => {
  const BYPASS = [
    "EXPLAIN PRAGMA defer_foreign_keys = ON",
    "EXPLAIN PRAGMA ignore_check_constraints = ON",
    "EXPLAIN QUERY PLAN PRAGMA foreign_keys = OFF",
    "explain query plan pragma foreign_keys=OFF",
    "EXPLAIN /* c */ PRAGMA ignore_check_constraints = ON",
    "EXPLAIN\t\nPRAGMA defer_foreign_keys = ON",
    "EXPLAIN -- c\nPRAGMA defer_foreign_keys = ON",
    " ; /* a */ ExPlAiN  QUERY\tPLAN -- x\n PRAGMA foreign_keys = OFF",
    "\t\nPRAGMA foreign_keys = OFF",
    "\r\nPRAGMA foreign_keys = OFF",
    "PRAGMA\tforeign_keys = OFF",
    "PRAGMA\nforeign_keys = OFF",
    "PRAGMA(foreign_keys) ",
    "PRAGMA/* c */foreign_keys = OFF",
    "PRAGMA ignore_check_constraints = ON",
    "EXPLAIN SELECT 1",
  ];
  const CAMPAIGN = "INSERT INTO campaign (id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'T', 'BOGUS', 1, 1, 'x')";

  it.each(BYPASS.flatMap((s) => (["run", "get", "all"] as const).map((m) => [m, s] as const)))(
    "%s(%j) → invalid_argument, строк 0, флаги соединения не тронуты",
    (m, sql) => {
      const r = uow.run((tx) => {
        rename(tx);
        tx[m](sql);
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      untouched();
      // последствие: CHECK продуктовой схемы 0001 по-прежнему действует в следующей единице
      const next = uow.run((tx) => tx.run(CAMPAIGN));
      expect(next.ok).toBe(false);
      expect(!next.ok && next.error.code).toBe("constraint_violation");
      expect(st.port.get("SELECT COUNT(*) AS n FROM campaign")).toEqual({ n: 0 });
    },
  );

  it("внешние ключи соединения действуют после отвергнутого EXPLAIN PRAGMA defer_foreign_keys", () => {
    st.port.run("CREATE TABLE par (id TEXT PRIMARY KEY)");
    st.port.run("CREATE TABLE chi (id TEXT PRIMARY KEY, p TEXT REFERENCES par(id))");
    const before = st.port.get<{ foreign_keys: number }>("PRAGMA foreign_keys");
    const r = uow.run((tx) => {
      try { tx.run("EXPLAIN PRAGMA defer_foreign_keys = ON"); } catch { /* проглочен */ }
    });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    const bad = uow.run((tx) => tx.run("INSERT INTO chi (id, p) VALUES ('a', 'нет')"));
    expect(bad.ok).toBe(false);
    // немедленный отказ, а не повторяемый отказ COMMIT
    expect(before).toEqual({ foreign_keys: 1 });
    expect(!bad.ok && bad.error.code).toBe("constraint_violation");
    expect(st.port.get("SELECT COUNT(*) AS n FROM chi")).toEqual({ n: 0 });
  });

  it("«PRAGMA»/«EXPLAIN» внутри строк, имён и параметров — не оператор: допустимы", () => {
    const r = uow.run((tx) => [
      tx.get("SELECT 'PRAGMA foreign_keys = OFF' AS s"),
      tx.get("SELECT ? AS s", ["EXPLAIN PRAGMA foreign_keys = OFF"]),
      tx.get("SELECT 1 AS explain_x"),
    ]);
    expect(r.ok).toBe(true);
  });

  it("многооператорный текст с PRAGMA вторым отвергается драйвером, флаги целы", () => {
    expect(() => uow.run((tx) => tx.run("SELECT 1; PRAGMA ignore_check_constraints = ON"))).toThrow(RangeError);
    const next = uow.run((tx) => tx.run(CAMPAIGN));
    expect(!next.ok && next.error.code).toBe("constraint_violation");
  });

  it("табличная функция pragma_* без аргументов только читает: флаги не меняются", () => {
    uow.run((tx) => tx.all("SELECT * FROM pragma_ignore_check_constraints"));
    const next = uow.run((tx) => tx.run(CAMPAIGN));
    expect(!next.ok && next.error.code).toBe("constraint_violation");
  });

  it("read: PRAGMA и EXPLAIN → SqlReadOnlyError; чтение схемы через pragma_table_info допустимо", () => {
    expect(() => uow.read((rd) => rd.all("PRAGMA table_info(project)"))).toThrow(SqlReadOnlyError);
    expect(() => uow.read((rd) => rd.all("EXPLAIN PRAGMA ignore_check_constraints = ON"))).toThrow(SqlReadOnlyError);
    const rows = uow.read((rd) => rd.all<{ name: string }>("SELECT name FROM pragma_table_info('project')"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((x) => x.name)).toContain("id");
  });
});
