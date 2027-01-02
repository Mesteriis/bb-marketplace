import { expect, it } from "vitest";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { pinnedToolset, readAttemptToolsetObservation, saveAttemptToolsetObservation } from "./attempt-toolset.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

it("старый пуск без strict сохраняет полный набор, восстановление обновляет состояние набора", () => {
  const db = createTestStorage();
  try {
    expect(runMigrations({ port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1, holdBreaking: false }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(pinnedToolset(db.port, "a1")).toEqual({
      selected: { strict: false, bridge: [], builtins: [], skills: [], servers: [] }, legacyBuiltins: true, legacyBridge: true,
    });
    saveAttemptToolsetObservation(uow, "a1", { state: "full", missing: [], reason: "toolset_workspace_unavailable" }, 2);
    expect(readAttemptToolsetObservation(db.port, "a1")).toEqual({ state: "full", missing: [], reason: "toolset_workspace_unavailable" });
    saveAttemptToolsetObservation(uow, "a1", { state: "selected", missing: ["fixture-skill"] }, 3);
    expect(readAttemptToolsetObservation(db.port, "a1")).toEqual({ state: "selected", missing: ["fixture-skill"] });
  } finally { db.close(); }
});
