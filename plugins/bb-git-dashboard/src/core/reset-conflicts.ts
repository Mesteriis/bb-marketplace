// What a hard or keep reset would write over: untracked or ignored things of the working copy at the paths the target
// brings. `git reset --hard` replaces them without a word. Pure: the adapter lists the paths and probes the disk.

/** Names compare in one Unicode form and without case: a file system that folds them (macOS) would put `README.md` over `readme.md`. */
const fold = (path: string) => path.normalize("NFC").toLowerCase();
const prefixes = (path: string) => {
  const parts = path.split("/");
  const out: string[] = [];
  for (let end = 1; end < parts.length; end++) out.push(parts.slice(0, end).join("/"));
  return out;
};

/** What the adapter found on disk: probed paths that exist, and parent directories of added paths that are symbolic links. */
export type DiskFacts = {present: ReadonlySet<string>; links: ReadonlySet<string>};

/** Every directory above the paths, once, shallowest first within a branch: the places to look at for a symbolic link. */
export function parentDirs(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const path of paths) for (const parent of prefixes(path)) seen.add(parent);
  return [...seen].sort();
}

/**
 * The paths worth a look on disk: for a path added under an untracked directory that Git lists as one entry (`dir/`), the
 * path itself and the directory's `.git`. A directory with its own `.git` is a nested repository, which a reset writes into.
 */
export function probesFor(paths: readonly string[], untracked: readonly string[]): string[] {
  const dirs = new Map<string, string>();
  for (const entry of untracked) if (entry.endsWith("/")) dirs.set(fold(entry.slice(0, -1)), entry);
  if (!dirs.size) return [];
  const probes = new Set<string>();
  for (const path of paths) for (const parent of prefixes(path)) {
    const dir = dirs.get(fold(parent));
    if (dir) { probes.add(dir + ".git"); probes.add(path); }
  }
  return [...probes].sort();
}

/**
 * The things in the way of the paths the target adds or changes, as the working copy has them: the same name, an untracked
 * file or link in place of a parent directory, a file where a directory is (or has untracked entries under it), a name that
 * differs only in case, a nested repository, a parent that is a symbolic link. One pass over the entries and each path's
 * parents, with sets: the cost is the number of entries and path components.
 */
export function resetConflicts(paths: readonly string[], untracked: readonly string[], disk: DiskFacts): string[] {
  const files = new Map<string, string>(), dirs = new Map<string, string>(), under = new Set<string>();
  for (const entry of untracked) {
    const isDir = entry.endsWith("/");
    const name = isDir ? entry.slice(0, -1) : entry;
    (isDir ? dirs : files).set(fold(name), entry);
    for (const parent of prefixes(name)) under.add(fold(parent));
  }
  const found = new Set<string>();
  for (const path of paths) {
    const key = fold(path);
    const same = files.get(key) ?? dirs.get(key);
    if (same) found.add(same);
    else if (under.has(key)) found.add(path + "/");
    for (const parent of prefixes(path)) {
      const folded = fold(parent);
      const file = files.get(folded);
      if (file) found.add(file);
      const dir = dirs.get(folded);
      if (dir && (disk.present.has(dir + ".git") || disk.present.has(path))) found.add(disk.present.has(dir + ".git") ? dir : path);
      if (disk.links.has(parent)) found.add(parent);
    }
  }
  return [...found].sort();
}
