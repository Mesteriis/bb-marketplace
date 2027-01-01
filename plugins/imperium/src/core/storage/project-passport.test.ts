import { expect, it } from "vitest";
import { createOpsKit } from "../../../tests/support/ops-kit.ts";
import { readPassport, readPassportRevision, rememberReadyRun, savePassport } from "./project-passport.ts";

it("добавочная миграция хранит паспорт по проекту и удаляет его вместе с проектом", () => {
  const kit = createOpsKit();
  try {
    expect(kit.uow.read(rd => readPassport(rd, "p1"))).toEqual({ check: null, run: null, checkOff: false });
    expect(kit.uow.run(tx => {
      tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
      savePassport(tx, "p1", { check: { command: "make check", source: "Makefile: check", by: "code" } }, "pipeline", 2);
    })).toMatchObject({ ok: true });
    expect(kit.uow.run(tx => savePassport(tx, "p1", { checkOff: true }, "owner", 3))).toMatchObject({ ok: true });
    expect(kit.uow.read(rd => readPassport(rd, "p1"))).toEqual({
      check: { command: "make check", source: "Makefile: check", by: "code" }, run: null, checkOff: true,
    });
    expect(kit.uow.run(tx => tx.run("DELETE FROM project WHERE id='p1'"))).toMatchObject({ ok: true });
    expect(kit.uow.read(rd => rd.all("SELECT project_id FROM project_passport"))).toEqual([]);
  } finally { kit.close(); }
});

it("после готовности хранит шаблон запуска, прежняя ревизия не затирает правку владельца", () => {
  const kit = createOpsKit();
  try {
    expect(kit.uow.run(tx => tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')")).ok).toBe(true);
    const observed = kit.uow.read(reader => readPassportRevision(reader, "p1"));
    const run = { command: "npm run dev -- --port {PORT}", ready: "/health", stop: null };
    expect(kit.uow.run(tx => rememberReadyRun(tx, "p1", observed, run, 2))).toMatchObject({ ok: true, value: true });
    expect(kit.uow.read(reader => readPassport(reader, "p1"))).toEqual({
      check: null, checkOff: false, run: { command: "npm run dev -- --port {PORT}", ready: "/health", stop: null, by: "agent" },
    });
    const before = kit.uow.read(reader => readPassportRevision(reader, "p1"));
    expect(kit.uow.run(tx => savePassport(tx, "p1", { run: { command: "make run", ready: "/ready", stop: null, by: "owner" } }, "owner", 3)).ok).toBe(true);
    expect(kit.uow.run(tx => rememberReadyRun(tx, "p1", before, run, 4))).toMatchObject({ ok: true, value: false });
    const owner = kit.uow.read(reader => readPassportRevision(reader, "p1"));
    expect(kit.uow.run(tx => rememberReadyRun(tx, "p1", owner, run, 5))).toMatchObject({ ok: true, value: false });
    expect(kit.uow.read(reader => readPassport(reader, "p1")).run).toEqual({ command: "make run", ready: "/ready", stop: null, by: "owner" });
  } finally { kit.close(); }
});
