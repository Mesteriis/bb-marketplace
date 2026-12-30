// Каталог навыков поверх порта (P6A-03, D469): только чтение. Хэш считается лишь по полному и неискажённому дереву; иначе —
// «содержимое недоступно» с причиной, без частичного хэша. Скрытые и исключённые хостом файлы в список не входят: они не
// читаются, не хэшируются и не доставляются — изменение такого файла хэш не меняет.
// Чтение файла по пути (`getSkillFileContent`) вносит P3C-05d; в продукт каталог до неё не подключён.
import { z } from "zod";
import { treeHash, type FileDigest } from "../../core/capabilities/skills/tree-hash.ts";
import type { CatalogEntry, CatalogFile, CatalogSource, UnavailableReason } from "../../core/capabilities/skills/delivery.ts";
import { adapterError, type AdapterResult, type CallOptions, type SkillsPort } from "../../core/ports/index.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";

export type CatalogPort = Pick<SkillsPort, "listSkills" | "listSkillFiles"> & {
  readonly getSkillFileContent?: (skillId: string, path: string, options?: CallOptions) => Promise<AdapterResult<{ readonly content: string; readonly truncated: boolean }>>;
};

/** Хост перечисляет не больше 200 файлов: ровно 200 от обрезанного списка не отличить. */
const LIST_LIMIT = 200;

// Отсутствующий признак усечения проходит схему и ниже считается усечением.
const ListSchema = z.object({ files: z.array(z.string()), truncated: z.unknown().optional() });
const ContentSchema = z.object({ content: z.string(), truncated: z.unknown().optional() });

async function attempt<T>(call: () => Promise<AdapterResult<T>>): Promise<AdapterResult<T>> {
  try {
    return await call();
  } catch {
    // Текст исключения хоста может нести путь или содержимое файла.
    return { ok: false, error: adapterError("AdapterUnavailable", "skill read failed") };
  }
}

function pathsOf(listed: unknown): readonly string[] | UnavailableReason {
  const parsed = ListSchema.safeParse(listed);
  if (!parsed.success) return "read_failed";
  if (parsed.data.truncated !== false) return "list_truncated";
  return parsed.data.files.length >= LIST_LIMIT ? "too_many_files" : parsed.data.files;
}

/**
 * Искажённый текст: U+FFFD от декодера хоста либо одинокий суррогат (с флагом `u` пара — один знак вне диапазона).
 * `sha256Hex` пишет суррогат тем же U+FFFD, поэтому разные строки дали бы один хэш.
 */
const DISTORTED = /[\uD800-\uDFFF\uFFFD]/u;

function digestOf(path: string, file: unknown): FileDigest | UnavailableReason {
  const parsed = ContentSchema.safeParse(file);
  if (!parsed.success) return "read_failed";
  if (parsed.data.truncated !== false) return "file_truncated";
  return DISTORTED.test(parsed.data.content) ? "not_text" : { path, sha256: sha256Hex(parsed.data.content) };
}

async function readDigest(port: CatalogPort, id: string, path: string, options?: CallOptions): Promise<FileDigest | UnavailableReason> {
  if (!port.getSkillFileContent) return "read_failed";
  const read = await attempt(async () => port.getSkillFileContent!(id, path, options));
  return read.ok ? digestOf(path, read.value) : "read_failed";
}

/** Все файлы списка по порядку; первый дефект прекращает чтение. */
async function readDigests(port: CatalogPort, id: string, paths: readonly string[], options?: CallOptions): Promise<FileDigest[] | UnavailableReason> {
  const digests: FileDigest[] = [];
  for (const path of paths) {
    const digest = await readDigest(port, id, path, options);
    if (typeof digest === "string") return digest;
    digests.push(digest);
  }
  return digests;
}

const kindOf = (path: string): CatalogFile["kind"] =>
  path.split("/").slice(0, -1).some((segment) => segment.toLowerCase() === "scripts") ? "script" : "reference";

type Tree = { readonly tree_hash: string; readonly files: readonly CatalogFile[] };

async function readTree(port: CatalogPort, id: string, options?: CallOptions): Promise<Tree | UnavailableReason> {
  const listed = await attempt(() => port.listSkillFiles(id, options));
  const paths = listed.ok ? pathsOf(listed.value) : "read_failed";
  if (typeof paths === "string") return paths;
  const digests = await readDigests(port, id, paths, options);
  if (typeof digests === "string") return digests;
  const hash = treeHash(digests);
  // Пустой список, повтор пути или путь вне дерева: прочитать такое дерево нельзя.
  return hash === null ? "read_failed" : { tree_hash: hash, files: paths.map((path) => ({ path, kind: kindOf(path) })) };
}

export async function readSkillTreeHash(port: CatalogPort, id: string, options?: CallOptions): Promise<string | null> {
  const tree = await readTree(port, id, options);
  return typeof tree === "string" ? null : tree.tree_hash;
}

/** Одинаковые байты — одна запись с перечнем источников; недоступные записи не схлопываются. */
function collapse(read: readonly { readonly source: CatalogSource; readonly tree: Tree | UnavailableReason }[]): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const byHash = new Map<string, CatalogSource[]>();
  for (const { source, tree } of read) {
    if (typeof tree === "string") {
      entries.push({ unavailable: tree, sources: [source] });
      continue;
    }
    const known = byHash.get(tree.tree_hash);
    if (known) known.push(source);
    else {
      const sources = [source];
      byHash.set(tree.tree_hash, sources);
      entries.push({ tree_hash: tree.tree_hash, sources, files: tree.files });
    }
  }
  return entries;
}

/**
 * Индекс каталога: порядок записей — по идентификатору регистрации. `only` — читаются деревья только этих регистраций:
 * пустой перечень не обращается к хосту вовсе (на хосте бывают сотни навыков, каждый читается по одному файлу).
 */
export async function readSkillCatalog(port: CatalogPort, options?: CallOptions, only?: ReadonlySet<string>): Promise<AdapterResult<readonly CatalogEntry[]>> {
  if (only?.size === 0) return { ok: true, value: [] };
  const listed = await attempt(() => port.listSkills(options));
  if (!listed.ok) return listed;
  const names = new Map(listed.value.map((s) => [s.id, s.name]));
  const read = [];
  for (const id of [...names.keys()].filter((key) => only?.has(key) ?? true).sort()) {
    read.push({ source: { id, name: names.get(id) as string }, tree: await readTree(port, id, options) });
  }
  return { ok: true, value: collapse(read) };
}
