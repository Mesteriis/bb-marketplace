// N-03 (T100): отклонённый асинхронный обработчик не оставляет необработанного отклонения промиса.
// Лежит в tests/: слушатель `process.on("unhandledRejection")` и таймер запрещены в src/core.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  st.port.run("CREATE TABLE thing (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
});
afterEach(() => st.close());

async function unhandledDuring(work: () => void): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => seen.push(reason);
  process.on("unhandledRejection", listener);
  try {
    work();
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    process.off("unhandledRejection", listener);
  }
  return seen;
}

describe("асинхронный обработчик", () => {
  it("run(async …): invalid_argument, откат, и продолжение после await не даёт необработанного отклонения", async () => {
    const uow = createUnitOfWork(st.port, () => null);
    let result: ReturnType<typeof uow.run> | undefined;
    const seen = await unhandledDuring(() => {
      result = uow.run(async (tx) => {
        tx.run("INSERT INTO thing (id, name) VALUES ('a', 'x')");
        await Promise.resolve();
        tx.run("INSERT INTO thing (id, name) VALUES ('b', 'y')");
      });
    });
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.error.code).toBe("invalid_argument");
    expect(seen).toEqual([]);
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing")).toEqual({ n: 0 });
  });

  it("read(async …): отказ без необработанного отклонения", async () => {
    const uow = createUnitOfWork(st.port, () => null);
    const seen = await unhandledDuring(() => {
      expect(() =>
        uow.read(async (r) => {
          await Promise.resolve();
          r.get("SELECT 1");
        }),
      ).toThrow();
    });
    expect(seen).toEqual([]);
  });
});
