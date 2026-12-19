// Загрузка JSON-фикстур протокола (P31-02): tests/fixtures/protocol/<имя>.json. В src/core читать файлы нельзя (node:fs запрещён), поэтому через tests/support.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadProtocolFixture(name: string): any {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/protocol/${name}.json`, import.meta.url)), "utf8"));
}
