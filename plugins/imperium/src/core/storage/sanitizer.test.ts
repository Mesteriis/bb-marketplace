// P7-08b: очиститель в единице работы — отказ `sensitive_payload` откатывает всё; без очистителя запись прежняя.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { cleanerOf, type Cleaner, type Sanitizer } from "./sanitizer.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

/** Двойник: «S» — известное значение, «!» — непроверяемое. */
const fake: Sanitizer = {
  text: <T>(value: T) => (String(value).includes("!") ? null : (String(value).replaceAll("S", "ref") as T)),
  record: <T>(value: T) => String(value).replaceAll("S", "rec") as T,
  dirty: (value) => String(value).includes("S"),
  holds: (value) => value.includes("S"),
};
const insert = "INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 1, 'x')";
const names = () => st.port.all<{ name: string }>("SELECT name FROM project ORDER BY id").map((row) => row.name);

const must = (owner: object): Cleaner => cleanerOf(owner) ?? expect.fail("очиститель не связан");

describe("cleanerOf", () => {
  it("text и record отдают очищенное, guard пропускает чистое", () => {
    const uow = createUnitOfWork(st.port, () => null, fake);
    const done = uow.run((tx) => {
      must(tx).guard("чисто");
      tx.run(insert, ["p1", must(tx).text("aSb")]);
      return must(tx).record("aSb");
    });
    expect(done).toEqual({ ok: true, value: "arecb" });
    expect(names()).toEqual(["arefb"]);
    expect([must(uow).dirty("S"), must(uow).dirty("a")]).toEqual([true, false]);
  });

  it.each([
    ["text", (clean: Cleaner) => void clean.text("!")],
    ["guard", (clean: Cleaner) => clean.guard("S")],
  ])("%s: отказ sensitive_payload откатывает единицу, даже если обработчик перехватил исключение", (_, act) => {
    const uow = createUnitOfWork(st.port, () => null, fake);
    const done = uow.run((tx) => {
      tx.run(insert, ["p1", "n"]);
      try {
        act(must(tx));
      } catch {
        /* проглочено */
      }
    });
    expect(!done.ok && [done.error.code, done.error.reason]).toEqual(["invalid_argument", "sensitive_payload"]);
    expect(names()).toEqual([]);
  });

  it("без очистителя связи нет: ни у транзакции, ни у единицы работы", () => {
    const uow = createUnitOfWork(st.port, () => null);
    const done = uow.run((tx) => cleanerOf(tx));
    expect([done, cleanerOf(uow)]).toEqual([{ ok: true, value: undefined }, undefined]);
  });
});
