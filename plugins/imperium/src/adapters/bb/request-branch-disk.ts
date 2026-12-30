// К3 (T1575): копия владельца глазами её диска. macOS не различает в имени ни регистр, ни форму Unicode, поэтому один путь
// git и другой могут быть одним файлом: что лежит по пути и как оно названо, говорит только диск.
import { createHash } from "node:crypto";
import { lstat, readdir, readlink, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { chunked, listed, type Change, type Git } from "./request-branch-git.ts";

const nfc = (path: string): string => path.normalize("NFC");
/** Два имени, которые такой диск не различает. */
export const same = (path: string): string => nfc(path).toLowerCase();

const additions = (changes: readonly Change[]) => changes.filter(({ status }) => status === "A");

function prefixes(path: string): string[] {
  const parts = path.split("/");
  return parts.map((_, at) => parts.slice(0, at + 1).join("/"));
}

function unicodeNames(paths: readonly string[], wanted?: ReadonlySet<string>): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  for (const path of paths) {
    for (const prefix of prefixes(path)) {
      const key = nfc(prefix);
      if (wanted && !wanted.has(key)) continue;
      const group = groups.get(key) ?? new Set<string>();
      group.add(prefix);
      groups.set(key, group);
    }
  }
  return groups;
}

function previousPart(prefix: string, removed: ReadonlyMap<string, Set<string>>): string {
  const names = removed.get(nfc(prefix));
  const spelling = names?.size === 1 ? names.values().next().value : undefined;
  return basename(spelling ?? prefix);
}

export function unicodeRenames(changes: readonly Change[]) {
  const removed = unicodeNames(changes.filter(({ status }) => status === "D").map(({ path }) => path));
  return additions(changes).flatMap((change) => {
    const oldPath = prefixes(change.path).map((prefix) => previousPart(prefix, removed)).join("/");
    return oldPath === change.path ? [] : [{ ...change, oldPath }];
  });
}

/** Две записи Git могут указывать на одно имя диска, даже если на диске пока нет ни одной. */
export async function unicodeCollision(git: Git, tree: string, changes: readonly Change[]): Promise<string[]> {
  const wanted = new Set(additions(changes).flatMap(({ path }) => prefixes(path)).map(nfc));
  if (wanted.size === 0) return [];
  const paths = await listed(git, ["ls-tree", "-r", "--name-only", "-z", tree]);
  return [...unicodeNames(paths, wanted).values()].filter((group) => group.size > 1).flatMap((group) => [...group]).sort();
}

/** Ошибки «по этому пути ничего нет»: имени нет либо на месте каталога в пути стоит файл. */
const gone = (error: NodeJS.ErrnoException): boolean => error.code === "ENOENT" || error.code === "ENOTDIR";

/** Есть ли что-нибудь по этому пути; всё, кроме «нет такого», считается «есть». */
export const occupied = (path: string): Promise<boolean> => lstat(path).then(() => true, (error: NodeJS.ErrnoException) => !gone(error));

export const isDirectory = (path: string): Promise<boolean> => lstat(path).then((entry) => entry.isDirectory(), () => false);

/** Путь лежит в настоящих каталогах: через ссылку git не пишет, и найденное за ней — другой файл. */
async function inside(root: string, path: string, known: Map<string, Promise<boolean>>): Promise<boolean> {
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join("/");
    const directory = known.get(parent) ?? isDirectory(join(root, parent));
    known.set(parent, directory);
    if (!(await directory)) return false;
  }
  return true;
}

/** Что лежит по путям сейчас: идентификатор объекта, «нет» (`absent`) или «другое» (`other`, в том числе каталог). */
export async function onDisk(root: string, git: Git, list: ReadonlyArray<{ readonly path: string; readonly newId: string }>): Promise<Map<string, string>> {
  const state = new Map<string, string>();
  const files: string[] = [];
  const parents = new Map<string, Promise<boolean>>();
  for (const { path, newId } of list) {
    const entry = !(await inside(root, path, parents)) ? null
      : await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => (gone(error) ? null : undefined));
    if (entry === null) state.set(path, "absent");
    else if (entry?.isSymbolicLink()) {
      const target = await readlink(join(root, path), "buffer");
      state.set(path, createHash(newId.length === 64 ? "sha256" : "sha1").update(`blob ${target.length}\0`).update(target).digest("hex"));
    } else if (entry?.isFile()) files.push(path);
    else state.set(path, "other");
  }
  const ids = await chunked(files, async (chunk) => {
    const { code, stdout } = await git(["hash-object", "--", ...chunk]);
    return code === 0 ? stdout.trim().split("\n") : chunk.map(() => "other");
  });
  files.forEach((path, i) => state.set(path, ids[i] ?? "other"));
  return state;
}

/** Прочитанные каталоги: у слияния тысячи путей, и каждый каталог читается один раз. */
type Listings = Map<string, Promise<ReadonlySet<string>>>;

/** Под каким именем диск держит `name` в каталоге; `undefined` — такого там нет. */
async function namedAs(directory: string, name: string, listings: Listings): Promise<string | undefined> {
  const listing = listings.get(directory) ?? readdir(directory).then((entries) => new Set(entries), () => new Set<string>());
  listings.set(directory, listing);
  const entries = await listing;
  if (entries.has(name)) return name;
  const other = [...entries].find((entry) => same(entry) === same(name));
  // Диск, различающий такие имена, по `name` ничего не найдёт: тогда это другой файл.
  return other !== undefined && (await occupied(join(directory, name))) ? other : undefined;
}

/** Как на диске записаны имена путей и их каталогов. */
export async function spellings(root: string, paths: readonly string[]): Promise<string[]> {
  const found = new Map<string, string>();
  const listings: Listings = new Map();
  for (const path of paths) {
    let actual = "";
    for (const part of path.split("/")) {
      const name = await namedAs(join(root, actual), part, listings);
      if (name === undefined) break;
      actual = actual === "" ? name : `${actual}/${name}`;
      found.set(same(actual), actual);
    }
  }
  // Сверху вниз: возвращать имя внутри каталога можно, когда сам он уже назван по-прежнему.
  return [...found.values()].sort((a, b) => a.split("/").length - b.split("/").length);
}

/** Имя по записанному пути, которое сейчас отличается от прежнего. */
async function renamed(root: string, path: string, listings: Listings): Promise<string | undefined> {
  const name = await namedAs(join(root, dirname(path)), basename(path), listings);
  return name === basename(path) ? undefined : name;
}

export async function misspelled(root: string, names: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  const listings: Listings = new Map();
  for (const path of names) if ((await renamed(root, path, listings)) !== undefined) found.push(path);
  return found;
}

/** Возвращает файлам и каталогам прежнее написание имён; не вышло — это покажет `misspelled`. */
export async function respell(root: string, names: readonly string[]): Promise<void> {
  const listings: Listings = new Map();
  for (const path of names) {
    const now = await renamed(root, path, listings);
    if (now === undefined) continue;
    await rename(join(root, dirname(path), now), join(root, path)).catch(() => undefined);
    listings.clear();
  }
}
