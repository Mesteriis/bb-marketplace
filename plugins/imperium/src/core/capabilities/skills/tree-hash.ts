// `tree_hash` навыка (P6A-03, D468): SHA-256 от JSON пар `[путь, sha256 содержимого]` в порядке путей (сравнение строк JS).
// Ядро получает готовые отпечатки файлов и байты не декодирует. Корень каталога и время в хэш не входят.
import { z } from "zod";
import { sha256Hex } from "../../storage/hash-chain.ts";

/** Относительный путь через `/`: без пустых сегментов (в том числе абсолютного), `.`, `..`, обратной косой и диска. */
const isTreePath = (path: string): boolean =>
  !path.includes("\\") && !/^[A-Za-z]:/.test(path) && path.split("/").every((s) => s !== "" && s !== "." && s !== "..");

const FilesSchema = z
  .array(z.strictObject({ path: z.string().refine(isTreePath), sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
  .min(1)
  .refine((files) => new Set(files.map((f) => f.path)).size === files.length);

export interface FileDigest {
  readonly path: string;
  /** Строчный hex SHA-256 полного содержимого: для текста — `sha256Hex`, для байтов считает адаптер. */
  readonly sha256: string;
}

/** Отпечаток дерева; `null` — список неприемлем (пуст, повтор пути, путь вне дерева, не тот вид записи). */
export function treeHash(files: unknown): string | null {
  const parsed = FilesSchema.safeParse(files);
  if (!parsed.success) return null;
  const pairs = parsed.data.map((f) => [f.path, f.sha256] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  return sha256Hex(JSON.stringify(pairs));
}
