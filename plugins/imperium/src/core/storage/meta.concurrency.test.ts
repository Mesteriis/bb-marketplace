import { expect, it } from "vitest";
import { withFileDatabases } from "../../../tests/support/sqlite-file-port.ts";
import { compareAndSetMeta } from "./meta.ts";
import { createUnitOfWork } from "./unit-of-work.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";

it("C-DOM-1 Q9: только immediate резервирует писателя до первого запроса", () => {
  withFileDatabases(({ port }, other) => {
    const write = () => other.port.transaction(() => other.port.run("CREATE TABLE probe (id TEXT)"));
    port.transaction(write);
    port.transaction(() => expect(() => other.port.run("INSERT INTO probe VALUES ('x')")).toThrow(/locked/), { immediate: true });
  });
});

it("P3A-07e D84: два снимка версии 3, ровно один переход на 4", () => {
  withFileDatabases((first, second) => {
    runMigrations({ ...first, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 1 });
    const key = "task_graph_rev:c";
    first.port.run("INSERT INTO meta VALUES (?, '3', 1, 1, 'user')", [key]);
    const writers = [first, second].map(({ port }) => {
      const expected = port.get<{value:string}>("SELECT value FROM meta WHERE key=?", [key])!.value;
      expect(expected).toBe("3");
      const unit = createUnitOfWork(port, () => null);
      return (next: string) => unit.run(tx => compareAndSetMeta(tx, key, expected, next, { now: 2, createdBy: "user" }));
    });
    for (const bad of ["3", "5"]) expect(writers[0](bad)).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "meta_task_graph_step" } });
    expect(writers[0]("4")).toEqual({ ok: true, value: true });
    expect(writers[1]("4")).toEqual({ ok: true, value: false });
    expect(second.port.get("SELECT value FROM meta WHERE key=?", [key])).toEqual({ value: "4" });
  });
});
