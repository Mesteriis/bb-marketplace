import { z } from "zod";

const bytes = z.number().int().nonnegative();

// `sha256` and any other extra key in the file are tolerated and dropped.
const manifestSchema = z.object({
  copied: z.array(z.object({ from: z.string().min(1), to: z.string().min(1), bytes })),
  skipped: z.array(z.object({ path: z.string().min(1), bytes })).default([]),
});

export type CopyManifest = z.infer<typeof manifestSchema>;

/** The manifest the new agent writes after copying files, or null when the JSON or its shape is wrong. */
export function parseCopyManifest(json: string): CopyManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = manifestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The one problem verifyCopies reports for a manifest that is missing, too large or not valid. */
export const UNREADABLE_MANIFEST = "Манифест копирования не читается";

function segments(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
}

/** A path from the manifest, cut so text written by an agent cannot bloat what is stored or returned. */
export function shorten(path: string): string {
  return path.length <= 300 ? path : `${path.slice(0, 300)}…`;
}

const isAbsolutePath = (path: string): boolean => path.startsWith("/");

// By path segments, never by string prefix: "/s/newer" is not inside "/s/new".
export function isInsideRoot(root: string, path: string): boolean {
  const base = segments(root);
  const parts = segments(path);
  if (!isAbsolutePath(path) || parts.includes("..")) return false;
  if (base.length === 0 || parts.length <= base.length) return false;
  return base.every((part, index) => parts[index] === part);
}

/** One problem per offending path: a `..` segment, a relative path, a source outside the old storage, a target outside the new one. */
export function checkManifestPaths(manifest: CopyManifest, oldRoot: string, newRoot: string): string[] {
  const problems: string[] = [];
  const check = (path: string, root: string, outside: string): void => {
    if (segments(path).includes("..")) problems.push(`Путь с «..»: ${shorten(path)}`);
    else if (!isAbsolutePath(path)) problems.push(`Путь не абсолютный: ${shorten(path)}`);
    else if (!isInsideRoot(root, path)) problems.push(`${outside}: ${shorten(path)}`);
  };
  for (const item of manifest.copied) {
    check(item.from, oldRoot, "Источник вне хранилища старого треда");
    check(item.to, newRoot, "Назначение вне хранилища нового треда");
  }
  for (const item of manifest.skipped) check(item.path, oldRoot, "Источник вне хранилища старого треда");
  return problems;
}
