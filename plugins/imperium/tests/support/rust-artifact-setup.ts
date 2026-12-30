// globalSetup Vitest (PR-04b, QA T1207): постоянные варианты артефакта собираются один раз ДО рабочих процессов, чтобы
// сборка с нуля не попадала в пределы времени `beforeAll`. Остальные варианты строятся по требованию под блокировкой.
//
// Собирается только если хоть один выбранный файл прямо или через свои импорты берёт `rust-artifact.ts` (T1227):
// запуск одного файла без Rust не должен ждать три сборки. Пропуск здесь не ломает тест — он соберёт по требованию.
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { removeOrphans } from "./build-lock.ts";
import { buildCoreWasm, type BuildOptions } from "./rust-artifact.ts";

/** Варианты, которые запрашивают тесты: поставляемый, с тестовыми операциями и с уменьшенным стеком. */
const VARIANTS: readonly BuildOptions[] = [{}, { testOps: true }, { stackSize: 262_144 }];

const ARTIFACT = resolve(dirname(fileURLToPath(import.meta.url)), "rust-artifact.ts");
/** Относительные спецификаторы `from "…"`, `import "…"`, `import("…")`. Лишнее совпадение стоит только лишней сборки. */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;

function importsOf(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(IMPORT)].flatMap(([, specifier]) => {
    const base = resolve(dirname(file), specifier!);
    const found = [base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")].find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
    return found === undefined ? [] : [found];
  });
}

function needsArtifact(files: readonly string[]): boolean {
  const queue = [...files];
  const seen = new Set(queue);
  for (const file of queue) {
    for (const next of importsOf(file)) {
      if (next === ARTIFACT) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/** Начало запуска тестов (и каждого повтора в режиме наблюдения): новая память неудач и, если нужно, предсборка. */
function prepare(files: readonly string[]): void {
  process.env.IMPERIUM_CORE_BUILD_RUN = randomBytes(8).toString("hex");
  if (!needsArtifact(files)) return;
  // Каждый вариант отдельно: неудача одного не отменяет остальные, и каждый ключ собирается здесь, вне пределов тестов.
  for (const options of VARIANTS) {
    try {
      buildCoreWasm(options);
    } catch (error) {
      // Без cargo или при ошибке в Rust остальные тесты должны идти; тесты ядра упадут сами с этой же причиной.
      console.warn(`Предсборка Rust-ядра не удалась: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export default function prebuildRustArtifacts(project: TestProject): void {
  removeOrphans(tmpdir());
  // Vitest записывает выбранные файлы в состояние до globalSetup.
  prepare(project.vitest.state.getPaths());
  project.onTestsRerun((specifications) => prepare(specifications.map((specification) => specification.moduleId)));
}
