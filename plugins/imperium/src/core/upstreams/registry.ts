// Реестр источников (P8-05, donors.md §4): формат `docs/upstreams/registry.json` и его загрузка в базу. Старт не
// обращается к сети доноров: источник зовётся только из `snapshot` — по явной проверке (R23-03).
import { z } from "zod";
import type { EntityRef } from "../storage/hash-chain.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { DiscoveredCommit } from "./candidate.ts";
import {
  VARIANTS, checkComponent, readComponent, registerComponent, upstreamFail, upstreamOk, type ComponentInput, type UpstreamResult, type Write,
} from "./component.ts";

/** Что увидел источник: новые коммиты от базового и хэш файла лицензии на вершине. */
export interface SourceSnapshot {
  readonly componentId: string;
  readonly commits: readonly DiscoveredCommit[];
  readonly licenseHash: string | null;
}

/** Порт источника донора; реализация — `src/adapters/bb/upstreams-git.ts`. */
export interface UpstreamSource {
  snapshot(component: ComponentInput): Promise<SourceSnapshot>;
}

export interface RegistryEntry extends ComponentInput {
  /** Внутренние зависимости и наши patchsets живут в файле реестра: колонок для них в `upstream_component` нет. */
  readonly internalDependencies: readonly string[];
  readonly patchsets: readonly string[];
}

const entry = z.object({
  id: z.string(), sourceUrl: z.string(), subdir: z.string(), baselineCommit: z.string(),
  license: z.object({ spdx: z.string(), fileHash: z.string() }).strict().nullable(),
  importedPaths: z.array(z.string()), variant: z.enum(VARIANTS), localPatchesRef: z.string().nullable(),
  internalDependencies: z.array(z.string()), patchsets: z.array(z.string()),
}).strict();

const registryFile = z.object({ schemaVersion: z.literal(1), components: z.array(entry) }).strict()
  .refine((file) => new Set(file.components.map((c) => c.id)).size === file.components.length);

export function parseRegistry(data: unknown): UpstreamResult<RegistryEntry[]> {
  const parsed = registryFile.safeParse(data);
  return parsed.success ? upstreamOk(parsed.data.components) : upstreamFail("upstream_invalid", "registry");
}

function componentOf({ internalDependencies: _dependencies, patchsets: _patchsets, ...component }: RegistryEntry): ComponentInput {
  return component;
}

function entryWrite(write: Write, id: string): Write {
  return write.journal === "command" ? write : { ...write, journal: { ...write.journal, id: `${write.journal.id}:${id}` } };
}

/** Регистрирует недостающие компоненты. Сначала проверяются все записи: негодная — не пишется ничего. */
function load(tx: Tx, entries: readonly RegistryEntry[], write: Write): UpstreamResult<{ registered: EntityRef[] }> {
  const components = entries.map(componentOf);
  for (const component of components) {
    const checked = checkComponent(component);
    if (!checked.ok) return checked;
  }
  const registered: EntityRef[] = [];
  for (const component of components) {
    if (readComponent(tx, component.id) !== null) continue;
    const result = registerComponent(tx, component, entryWrite(write, component.id));
    if (!result.ok) return result;
    registered.push(result.value.ref);
  }
  return upstreamOk({ registered });
}

export function createUpstreamRegistry(source: UpstreamSource) {
  return {
    load,
    /** Компонент читается сразу, источник отвечает позже: вызывать вне команды (execute обработчик синхронный). */
    snapshot(reader: SqlReader, componentId: string): Promise<UpstreamResult<SourceSnapshot>> {
      const component = readComponent(reader, componentId);
      if (component === null) return Promise.resolve(upstreamFail("upstream_component_not_found"));
      return source.snapshot(component).then(upstreamOk);
    },
  };
}
