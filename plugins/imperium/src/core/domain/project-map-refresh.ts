import { PART_LINES, type Inventory, type Part } from "./introduction.ts";
import type { ProjectMap } from "./introduction-map.ts";

export interface MapRefreshPlan {
  readonly parts: readonly Part[];
  readonly selected: readonly string[];
  readonly unread: ProjectMap["unread"];
  readonly incomplete: boolean;
}

const OUTSIDE = "Файл вне частей карты";
const TOO_LARGE = "Файл не помещается в обновляемую часть";

export const unassignedMapFiles = (unread: ProjectMap["unread"]): boolean =>
  unread.some(({ reason }) => reason === OUTSIDE || reason === TOO_LARGE);

/** Папка и её предки сопоставлены с единственной частью или отмечены как общие. */
function folderOwners(parts: readonly Part[]): ReadonlyMap<string, Part | null> {
  const owners = new Map<string, Part | null>();
  for (const part of parts) {
    for (const path of part.paths) {
      let at = path.lastIndexOf("/");
      do {
        const folder = at === -1 ? "" : path.slice(0, at);
        const previous = owners.get(folder);
        if (previous !== part) owners.set(folder, previous === undefined ? part : null);
        at = at <= 0 ? -1 : path.lastIndexOf("/", at - 1);
      } while (at !== -1);
    }
  }
  return owners;
}

function nearest(path: string, owners: ReadonlyMap<string, Part | null>): Part | undefined {
  let at = path.lastIndexOf("/");
  if (at === -1) return owners.get("") ?? undefined;
  while (at > 0) {
    const owner = owners.get(path.slice(0, at));
    if (owner !== undefined) return owner ?? undefined;
    at = path.lastIndexOf("/", at - 1);
  }
  return undefined;
}

/** Сохраняет принадлежность известных файлов. У нового файла должен быть единственный ближайший раздел. */
export function planMapRefresh(map: ProjectMap, inventory: Inventory, paths: readonly string[] | null): MapRefreshPlan {
  const changed = new Set(paths);
  const files = new Map(inventory.files.map(file => [file.path, file]));
  const known = new Set([...map.parts.flatMap(part => part.paths), ...map.unread.map(one => one.path)]);
  const unread = new Map(map.unread.filter(one => files.has(one.path)).map(one => [one.path, one.reason]));
  const selected: string[] = [];
  const additions = new Map<string, string[]>();
  const owners = folderOwners(map.parts);

  for (const file of inventory.files) {
    if (known.has(file.path)) continue;
    const owner = file.kind === "text" ? nearest(file.path, owners) : undefined;
    if (owner === undefined) {
      if (file.kind === "text") unread.set(file.path, OUTSIDE);
    } else {
      const current = additions.get(owner.key) ?? [];
      current.push(file.path);
      additions.set(owner.key, current);
    }
  }
  const parts: Part[] = [];
  for (const part of map.parts) {
    let count = 0;
    const current: string[] = [];
    const appended = additions.get(part.key) ?? [];
    for (const path of [...part.paths, ...appended]) {
      const file = files.get(path);
      if (file === undefined) continue;
      if (file.kind !== "text" || count + file.lines > PART_LINES) {
        unread.set(path, TOO_LARGE);
        continue;
      }
      count += file.lines;
      current.push(path);
    }
    if (current.length === 0) continue;
    parts.push({ key: part.key, title: part.title, paths: current });
    if (paths === null || appended.length > 0 || current.length !== part.paths.length || part.paths.some(path => changed.has(path))) selected.push(part.key);
  }
  const unreadFiles = [...unread].map(([path, reason]) => ({ path, reason }));
  return { parts, selected, incomplete: unassignedMapFiles(unreadFiles), unread: unreadFiles };
}
