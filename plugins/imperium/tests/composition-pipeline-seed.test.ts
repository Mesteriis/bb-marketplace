// К1-seed (T1575): «Разработка» ставится настоящим корнем при включении плагина — на базе, где роли и агенты уже есть,
// и второй раз ничего не пишет.
import { afterEach, describe, expect, it, vi } from "vitest";
import { host, settle, sql, start } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { HOST_OPTIONS, installed, REAL } from "./support/installed-world.ts";

afterEach(() => disposeStorageHosts());

const MODELS = ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"].map((model) => ({ id: model, model }));
const WITH_MODELS = {
  ...HOST_OPTIONS,
  areas: {
    ...HOST_OPTIONS.areas,
    system: {
      ...(HOST_OPTIONS.areas!["system"] as object),
      executionOptions: async ({ providerId }: { providerId?: string }) => (providerId === undefined
        ? { providers: [{ id: "claude-code", available: true }], models: [], modelLoadError: null }
        : { providers: [], models: MODELS, modelLoadError: null }),
    },
  },
};
/** Всё, что мог бы написать посев; прочие события старта (среда узла) — не его. */
const WRITTEN = [
  "SELECT * FROM agent_role", "SELECT * FROM pipeline", "SELECT * FROM pipeline_version", "SELECT * FROM agent_profile",
  "SELECT * FROM event WHERE action IN ('role.seeded', 'pipeline.seeded')",
] as const;

describe("посев в настоящем корне", () => {
  it("частичный каталог ставит заготовки, полный обновляет их один раз, журнал цел", async () => {
    // Прежний запуск без Opus и Haiku сохраняет заготовки.
    const before = await installed(false);
    await vi.waitFor(() => expect(sql(before.h).all("SELECT id, head_version FROM pipeline ORDER BY id")).toEqual([
      { id: "development", head_version: 1 }, { id: "existing-project", head_version: 1 }, { id: "new-project", head_version: 1 }, { id: "project-scheme", head_version: 1 },
    ]));
    await before.h.unload();

    const first = await start(host(before.h.storageHost, WITH_MODELS), REAL);
    await vi.waitFor(() => expect(sql(first.h).all("SELECT id, name, head_version FROM pipeline ORDER BY id")).toEqual([
      { id: "development", name: "Разработка", head_version: 2 },
      { id: "existing-project", name: "Знакомство с проектом", head_version: 2 },
      { id: "new-project", name: "Новый проект", head_version: 2 },
      { id: "project-scheme", name: "Схема проекта", head_version: 1 },
    ]));
    expect(sql(first.h).all("SELECT COUNT(*) AS n FROM agent_role")).toEqual([{ n: 15 }]);
    // Профили посев не публикует.
    expect(sql(first.h).all("SELECT 1 FROM agent_profile")).toEqual([]);
    const written = () => WRITTEN.map((query) => sql(first.h).all(query));
    const snapshot = written();
    await first.h.unload();

    const again = await start(host(before.h.storageHost, WITH_MODELS), REAL);
    await settle();
    expect(written()).toEqual(snapshot);
    expect(again.status()).toMatchObject({ outcome: "ready", journal: "ok" });
  });
});
