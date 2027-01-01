import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createTestStorage } from "../support/sqlite-port.ts";

it("добавление колонки требует решения о переносе в файл заявки", () => {
  const storage = createTestStorage();
  try {
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    const tables = storage.port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
    const actual = Object.fromEntries(tables.filter(({ name }) => !name.startsWith("_bb_") && !name.startsWith("sqlite_")).map(({ name }) => [
      name, storage.port.all<{ name: string }>("SELECT name FROM pragma_table_info(?) ORDER BY name", [name]).map((column) => column.name).join(" "),
    ]));
    // По умолчанию колонка исключена. Разрешённые поля имеют вид в проекции export-read и transfer-fields.
    const { $transfer, ...reviewed } = JSON.parse(readFileSync(new URL("./fixtures/transfer-table-columns.json", import.meta.url), "utf8"));
    expect(actual).toEqual(reviewed);
    expect($transfer).toEqual({
      "pipeline_card.continues_started": "omit",
      "pipeline_run.finish_started": { field: "run.finishStarted", whenEnabled: true, whenDisabled: "omit" },
    });
  } finally {
    storage.close();
  }
});
