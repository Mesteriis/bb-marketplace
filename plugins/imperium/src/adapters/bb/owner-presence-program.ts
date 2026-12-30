// T1556: где лежит поставляемая программа проверки присутствия — `<корень>/presence/`. Отдельный модуль: тесты подменяют его,
// чтобы настоящее окно macOS из них не вызывалось.
import { readFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PresenceProgram } from "./owner-presence.ts";

/** Корень плагина по каталогу модуля: `<корень>/dist` или `<корень>/src/adapters/bb`; выше корня не ищется. */
function pluginRootOf(dir: string): string | null {
  if (basename(dir) === "dist") return dirname(dir);
  return dir.split(sep).slice(-3).join("/") === "src/adapters/bb" ? dirname(dirname(dirname(dir))) : null;
}

export function presenceProgram(moduleUrl: string = import.meta.url): PresenceProgram | null {
  const root = pluginRootOf(dirname(fileURLToPath(moduleUrl)));
  if (root === null) return null;
  try {
    const { sha256 } = JSON.parse(readFileSync(join(root, "presence", "BUILD-INFO.json"), "utf8")) as { sha256?: unknown };
    return typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256) ? { path: join(root, "presence", "imperium-presence"), sha256 } : null;
  } catch {
    return null;
  }
}
