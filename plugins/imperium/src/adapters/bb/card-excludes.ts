// Каталоги пакетов и кэшей исполнителя не идут ни в ветку карточки, ни в отпечаток копии, только когда каталог целиком
// чужой: в нём нет ни одного отслеживаемого файла и это видно по нему самому. Всё прочее с тем же именем законное и
// фиксируется целиком. Правило одно на фиксацию и отпечаток, `.gitignore` проекта сильнее него.
import { createHash, randomUUID } from "node:crypto";
import { lstat, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

interface Rule {
  /** Манифест рядом с каталогом. */
  readonly beside?: string;
  /** Манифест внутри каталога. */
  readonly inside?: string;
  /** Мусор самих запусков: о таком пропуске исполнителю не сообщают. */
  readonly junk?: true;
}

const WEB: Rule = { beside: "package.json" };
const ENVIRONMENT: Rule = { inside: "pyvenv.cfg" };
const CACHE: Rule = { junk: true };

const DIRECTORIES: ReadonlyMap<string, Rule> = new Map([
  ["node_modules", WEB], [".next", WEB], [".nuxt", WEB], [".turbo", WEB], [".parcel-cache", WEB], [".gradle", {}],
  [".venv", ENVIRONMENT], ["venv", ENVIRONMENT],
  ["__pycache__", CACHE], [".pytest_cache", CACHE], [".mypy_cache", CACHE], [".ruff_cache", CACHE], [".tox", CACHE],
]);

/** Мусорные файлы — по имени, манифест им не нужен. */
const JUNK_FILES: readonly string[] = ["*.pyc"];
/** Какие из них лежат в копии. */
export const JUNK: readonly string[] = ["ls-files", "-o", "-i", "-z", ...JUNK_FILES.map((name) => `--exclude=${name}`)];

/** Кандидаты: неотслеживаемое с этими именами, свёрнутое до каталога. Каталог с отслеживаемым git не сворачивает. */
export const CANDIDATES: readonly string[] = [
  "ls-files", "-o", "-i", "--directory", "-z", ...[...DIRECTORIES.keys()].map((name) => `--exclude=${name}`),
];
/** Что из названного проект сам не игнорирует; пустые каталоги не в счёт. */
export const UNIGNORED: readonly string[] = ["ls-files", "-o", "--exclude-standard", "--directory", "--no-empty-directory", "-z", "--"];

/** git в корне рабочей копии: перечень, разделённый нулями. */
export type Listing = (args: readonly string[]) => Promise<readonly string[]>;

interface Foreign {
  /** Путь от корня; каталог — с косой чертой на конце. */
  readonly path: string;
  readonly junk: boolean;
}

const there = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** Символическая ссылка с таким именем чужая всегда: она указывает на эту машину. */
async function proven(at: string, directory: boolean, { beside, inside }: Rule): Promise<boolean> {
  const stats = await lstat(at).catch(() => undefined);
  if (stats?.isSymbolicLink()) return true;
  if (!directory) return false;
  if (beside !== undefined) return there(join(dirname(at), beside));
  return inside === undefined || there(join(at, inside));
}

async function foreign(root: string, entry: string): Promise<Foreign | undefined> {
  const directory = entry.endsWith("/");
  const parts = (directory ? entry.slice(0, -1) : entry).split("/");
  const rule = DIRECTORIES.get(parts.at(-1)!);
  // Внутри такого же каталога, который не исключён, всё — часть его самого.
  if (rule === undefined || parts.slice(0, -1).some((part) => DIRECTORIES.has(part))) return undefined;
  return (await proven(join(root, ...parts), directory, rule)) ? { path: entry, junk: rule.junk === true } : undefined;
}

/** Строка исключения ровно этого пути от корня. */
const pattern = (path: string): string => `/${path.replace(/[*?[\\]/g, "\\$&")}`;

export interface CardExcludes {
  /** Файл для `core.excludesFile`: слабее `.gitignore` проекта, поэтому названное там добавить по-прежнему можно. */
  readonly file: string;
  /** Исключённые каталоги и ссылки. */
  readonly directories: readonly string[];
  /** Из них те, без которых карточка пуста: не мусор самих запусков. */
  readonly substantial: readonly string[];
}

/** Мусорные файлы вне уже названных каталогов. */
export async function junkFiles(list: Listing, directories: readonly string[]): Promise<readonly string[]> {
  const ignored = directories.filter((directory) => directory.endsWith("/")).map((directory) => `--exclude=!${pattern(directory)}**`);
  return list([...JUNK, ...ignored]);
}

/** `list` — git без этих исключений. Имя файла — от содержимого и пишется переименованием: полупустым его не прочесть. */
export async function cardExcludes(list: Listing, root: string, scratch: string): Promise<CardExcludes> {
  const found = (await Promise.all((await list(CANDIDATES)).map((entry) => foreign(root, entry)))).filter((one) => one !== undefined);
  const text = `${[...JUNK_FILES, ...found.map(({ path }) => pattern(path))].join("\n")}\n`;
  const file = join(scratch, `imperium-card-excludes-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
  const draft = `${file}.${randomUUID()}`;
  await writeFile(draft, text);
  await rename(draft, file);
  return { file, directories: found.map(({ path }) => path), substantial: found.filter((one) => !one.junk).map(({ path }) => path) };
}
