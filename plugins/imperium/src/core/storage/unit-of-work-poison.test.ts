// P3A-06: закрытие обхода операторов управления транзакцией (N-1, N-2) и «отравление» единицы работы (P3A-05 N-3).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, InvalidArgument, openUnitCount, type UnitOfWork } from "./unit-of-work.ts";
import { appendEvent, type EventInput } from "./journal.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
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
    expect(runMigrations({ port: st2.port, host: st2.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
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
