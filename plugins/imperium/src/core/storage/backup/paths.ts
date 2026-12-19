// Проверка места копии (P8-02, решение D6/Q-16): `backup.path` — абсолютный каталог ВНЕ каталога плагина, иначе копия
// исчезнет вместе с `files/` при деинсталляции или окажется рядом с `data.db`. Чистые строки, без файловой системы:
// симлинки раскрывает порт `realDirectory`.
import { backupFail, type BackupFilesPort, type BackupResult } from "./types.ts";

interface Parsed {
  readonly root: string;
  readonly parts: readonly string[];
}

/** Лексическая нормализация абсолютного пути: «.», «..», повторные и обратные слэши. `null` — путь не абсолютный. */
export function parseAbsolute(path: string): Parsed | null {
  const drive = /^([A-Za-z]:)[\\/]/.exec(path);
  const root = drive ? `${(drive[1] as string).toLowerCase()}/` : /^[\\/]/.test(path) ? "/" : null;
  if (root === null || path.includes("\0")) return null;
  const parts: string[] = [];
  for (const part of path.slice(drive ? 3 : 1).split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return { root, parts };
}

export const joinParsed = (p: Parsed): string => p.root + p.parts.join("/");

/**
 * Сравнение без учёта регистра только там, где его не различает сама файловая система (macOS APFS: `Plugin` и `plugin` —
 * один каталог). На регистрозависимой системе это был бы ложный отказ соседу, отличающемуся регистром. Тип системы
 * определяет порт (`caseInsensitive`) по каталогу плагина; не удалось — как будто не различает (пропуск хуже ложного отказа).
 */
const key = (p: Parsed, insensitive: boolean): string => (insensitive ? joinParsed(p).toLowerCase() : joinParsed(p));

const inside = (path: Parsed, dir: Parsed, insensitive: boolean): boolean => {
  const a = key(path, insensitive);
  const d = key(dir, insensitive);
  return a === d || a.startsWith(d.endsWith("/") ? d : `${d}/`);
};

/** Реальный вид пути: ближайший существующий предок раскрывается портом, остаток дописывается как есть. */
function realForm(path: Parsed, files: BackupFilesPort): Parsed {
  for (let keep = path.parts.length; keep >= 0; keep -= 1) {
    const ancestor = joinParsed({ root: path.root, parts: path.parts.slice(0, keep) });
    const real = files.realDirectory(ancestor);
    if (real === null) continue;
    const parsed = parseAbsolute(real);
    if (parsed !== null) return { root: parsed.root, parts: [...parsed.parts, ...path.parts.slice(keep)] };
  }
  return path;
}

/**
 * Путь допустим, если он абсолютный и ни лексически, ни после раскрытия ссылок не лежит внутри каталога плагина.
 * Возвращает нормализованный путь (без «..», слэшей на конце).
 */
export function checkOutsidePlugin(path: string, pluginDirs: readonly string[], files: BackupFilesPort): BackupResult<string> {
  const target = typeof path === "string" ? parseAbsolute(path) : null;
  if (target === null) {
    return backupFail("path_not_absolute", "Путь для резервных копий должен быть абсолютным: укажите полный путь к каталогу вне каталога плагина.");
  }
  const dirs = pluginDirs.map(parseAbsolute);
  if (dirs.length === 0 || dirs.some((d) => d === null)) {
    return backupFail("plugin_dir_unknown", "Каталог плагина неизвестен, поэтому проверить, что копии лягут вне его, нельзя. Копия не сделана.");
  }
  const known = dirs as Parsed[];
  const realTarget = realForm(target, files);
  for (const dir of known) {
    const realDir = realForm(dir, files);
    const ci = files.caseInsensitive(joinParsed(realDir));
    // Сравнения с `dir` (не раскрытым) лишни: `realDir` равен `dir`, если ссылок нет, и шире него, если они есть.
    if (inside(target, realDir, ci) || inside(realTarget, realDir, ci)) {
      return backupFail(
        "path_inside_plugin",
        "Путь для резервных копий лежит внутри каталога плагина: при удалении плагина копии исчезнут вместе с ним. Выберите каталог вне плагина.",
      );
    }
  }
  return { ok: true, value: joinParsed(target) };
}
