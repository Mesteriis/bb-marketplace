// P3D-10 (4), (9): запись запуска пишется в одном месте — обычный запуск и ручной пуск проходят одни проверки. Проверяется по
// исходникам: каждая вставка в `remote_dispatch` вне тестов.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const INSERT = /\b(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+["`\[]?remote_dispatch\b/gi;
const inserts = (file: string, text: string): string[] => (text.match(INSERT) ?? []).map(() => file);

describe("единственное место записи запуска", () => {
  it("в src вне тестов — одна вставка, в реестре", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.includes("migrations"))
      .flatMap((file) => inserts(file, readFileSync(join(SRC, file), "utf8")));
    expect(found).toEqual(["core/orchestration/dispatch/registry.ts"]);
  });

  it.each([
    'tx.run("INSERT INTO remote_dispatch (dispatch_id) VALUES (?)")',
    "insert   into\n remote_dispatch values (1)",
    "INSERT OR REPLACE INTO `remote_dispatch` VALUES (1)",
    "REPLACE INTO remote_dispatch VALUES (1)",
  ])("вторая вставка видна: %s", (source) => {
    expect(inserts("x.ts", source)).toEqual(["x.ts"]);
  });
});
