import { checkEntryName } from "./archive-guard.ts";
import { CommanderError } from "./errors.ts";
import type { PlanItem } from "./model.ts";
import { isAncestorOrSelf, type NameSegment } from "./path.ts";

/**
 * The names inside the archive of a pack plan's items (S14b). A pack plan lists every entry as an item whose target
 * is the archive file itself, so the name comes from the source: a top-level source keeps its last segment, and what
 * lies below a directory source keeps its path relative to that directory's parent. A directory is listed before its
 * children, so an item below the current root belongs to it and any other item starts a new root.
 */
export function packEntryNames(items: readonly PlanItem[], caseSensitive = true): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let root: { endpoint: string; path: NonNullable<PlanItem["source"]>["path"] } | null = null;
  for (const item of items) {
    const source = item.source;
    if (source === null) throw new CommanderError("invalid_path", "A pack item needs a source");
    const below = root !== null && root.endpoint === source.endpoint && source.path.segments.length > root.path.segments.length
      && isAncestorOrSelf(root.path, source.path, caseSensitive);
    if (!below) root = { endpoint: source.endpoint, path: source.path };
    const base = root!.path.segments.length - 1;
    const segments: NameSegment[] = source.path.segments.slice(base);
    if (segments.some((segment) => "b" in segment)) throw new CommanderError("invalid_name", "A name cannot be stored in an archive");
    const name = segments.map((segment) => ("t" in segment ? segment.t : "")).join("/");
    if (checkEntryName(name) === "refused") {
      throw new CommanderError("invalid_name", "A name is not allowed in an archive");
    }
    const key = caseSensitive ? name : name.toLowerCase();
    if (seen.has(key)) throw new CommanderError("invalid_path", "Two items would get the same name in the archive");
    seen.add(key);
    names.push(name);
  }
  return names;
}

/** "zip" or "tar" from the archive's file name; anything else is refused. */
export function packFormatOf(name: NameSegment): "zip" | "tar" {
  const text = "t" in name ? name.t.toLowerCase() : "";
  if (text.endsWith(".zip") && text.length > 4) return "zip";
  if (text.endsWith(".tar") && text.length > 4) return "tar";
  throw new CommanderError("invalid_name", "An archive name must end in .zip or .tar");
}

