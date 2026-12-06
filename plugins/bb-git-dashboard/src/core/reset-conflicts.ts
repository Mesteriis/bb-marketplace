// What a hard or keep reset would write over: untracked or ignored things of the working copy at the paths the target
// brings. `git reset --hard` replaces them without a word. Pure: the adapter lists the paths and probes the disk.

/** Names compare in one Unicode form and without case: a file system that folds them (macOS) would put `README.md` over `readme.md`. */
const fold = (path: string) => { work.folds++; return path.normalize("NFC").toLowerCase(); };
const prefixes = (path: string) => {
  const parts = path.split("/");
  const out: string[] = [];
  for (let end = 1; end < parts.length; end++) out.push(parts.slice(0, end).join("/"));
  return out;
};

export type Kind = "dir" | "link" | "file";
/** What the adapter found on disk: what each probed path is (a path that is not there is left out), and the parent directories that are untracked symbolic links. */
export type DiskFacts = {seen: ReadonlyMap<string, Kind>; links: ReadonlySet<string>;
  /**
   * Tracked paths (files in the index) that are directories on disk. `git ls-files --others --directory` lists
   * nothing for such a directory (and without `--directory` lists what is in it), so the listing cannot be trusted here.
   */
  directories?: ReadonlySet<string>};
/** Counts what the comparison does, so a test can tell a linear pass from a quadratic one. */
export const work = {folds: 0};

/** Every directory above the paths, once, shallowest first within a branch: the places to look at for a symbolic link. */
export function parentDirs(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const path of paths) for (const parent of prefixes(path)) seen.add(parent);
  return [...seen].sort();
}

/** The entries Git lists as one directory (`dir/`), by folded name. */
const collapsed = (untracked: readonly string[]) => {
  const dirs = new Map<string, string>();
  for (const entry of untracked) if (entry.endsWith("/")) dirs.set(fold(entry.slice(0, -1)), entry);
  return dirs;
};

/** For a path under a directory listed as one entry: that entry, and the paths between it and the path (the path last). */
function below(path: string, dirs: ReadonlyMap<string, string>) {
  const parts = path.split("/");
  for (let end = 1; end < parts.length; end++) {
    const dir = dirs.get(fold(parts.slice(0, end).join("/")));
    if (dir) return {dir, between: Array.from({length: parts.length - end}, (_, index) => parts.slice(0, end + 1 + index).join("/"))};
  }
  return null;
}

/**
 * The paths worth a look on disk: for a path under an untracked directory that Git lists as one entry (`dir/`), the directory's
 * `.git` (a nested repository, which a reset writes into), every path between the directory and the path, and the path. Git
 * does not say what is inside such an entry, and a file where a directory should be sits anywhere along the way.
 */
export function probesFor(paths: readonly string[], untracked: readonly string[]): string[] {
  const dirs = collapsed(untracked);
  if (!dirs.size) return [];
  const probes = new Set<string>();
  for (const path of paths) {
    const found = below(path, dirs);
    if (!found) continue;
    probes.add(found.dir + ".git");
    for (const between of found.between) probes.add(between);
  }
  return [...probes].sort();
}

/**
 * The things in the way of the paths a hard or keep reset may write, as the working copy has them: the same name, an
 * untracked file or link in place of a parent directory, a file where a directory is (or has untracked entries under it), a
 * name that differs only in case, a nested repository, a parent that is a symbolic link, and, under an untracked directory
 * Git lists as one entry, anything probed along the way that is not a directory or is the path itself. One pass over the
 * entries and each path's parents, with sets: the cost is the number of entries and path components.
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
  for (const directory of disk.directories ?? []) found.add(directory + "/");
  for (const path of paths) {
    const key = fold(path);
    const same = files.get(key) ?? dirs.get(key);
    if (same) found.add(same);
    else if (under.has(key)) found.add(path + "/");
    for (const parent of prefixes(path)) {
      const file = files.get(fold(parent));
      if (file) found.add(file);
      if (disk.links.has(parent)) found.add(parent);
    }
    const inside = below(path, dirs);
    if (inside) {
      if (disk.seen.has(inside.dir + ".git")) found.add(inside.dir);
      for (const between of inside.between) {
        const kind = disk.seen.get(between);
        // Present and not a directory: a file or link where a directory is needed; the path itself present, of any kind, is overwritten.
        if (kind && (kind !== "dir" || between === path)) found.add(between);
      }
    }
  }
  return [...found].sort();
}

/**
 * The names Git gives the loser of a conflict between a file and a directory of one name: `<stem>~<label>` (`d~HEAD`, `d~side`,
 * `d~Updated upstream`, `d~Stashed changes`, `d~HEAD_0`), written beside the stem, over whatever has that name. Such a name is not a
 * path of either side, so no list of changed paths holds it; the rule is deliberately wide: any entry of a directory that holds a
 * stem, with a `~` after the stem (the last one in the name, any text after it) and not tracked, is in the way (an empty label, `file~` of an editor, is not a name Git gives). `listings` is the
 * names in each directory (the adapter reads the directories that hold a stem); `stems` are the paths of both sides, the paths the
 * action writes and the directories above them. Folded like the rest (case, Unicode form); linear in the entries.
 */
export function companionNames(listings: ReadonlyMap<string, readonly string[]>, stems: Iterable<string>, tracked: ReadonlySet<string>): string[] {
  const wanted = new Set<string>();
  for (const stem of stems) wanted.add(fold(stem));
  const found: string[] = [];
  for (const [dir, names] of listings) {
    const prefix = dir ? dir + "/" : "";
    for (const name of names) {
      const at = name.lastIndexOf("~");
      if (at > 0 && at < name.length - 1 && !tracked.has(prefix + name) && wanted.has(fold(prefix + name.slice(0, at)))) found.push(prefix + name);
    }
  }
  return found.sort();
}
