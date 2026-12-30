import { expect, it, vi } from "vitest";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { deferred } from "../../../tests/support/deferred.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { drainPipeline, whileLoaded } from "./pipeline-lifetime.ts";

it("после предела выгрузки запоздавший проход всё равно не пишет", async () => {
  vi.useFakeTimers();
  const db = createTestStorage();
  try {
    db.port.run("CREATE TABLE probe (value TEXT)");
    let stopped = false;
    const uow = whileLoaded(createUnitOfWork(db.port, () => null), () => stopped);
    const reply = deferred<void>();
    const old = reply.promise.then(() => uow.run((tx) => tx.run("INSERT INTO probe VALUES ('прежняя загрузка')")));
    stopped = true;
    const done = vi.fn();
    const unloaded = drainPipeline(old.then(() => undefined)).then(done);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await unloaded;
    expect(done).toHaveBeenCalledTimes(1);
    reply.resolve();
    await expect(old).resolves.toMatchObject({ ok: false, error: { reason: "pipeline_unloaded" } });
    expect(db.port.all("SELECT value FROM probe")).toEqual([]);
  } finally {
    db.close();
    vi.useRealTimers();
  }
});
