// Runs on the machine of the thread: reads and checks files there. Provider
// session files are only read; the one write goes into the thread's own storage.
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { checkManifestPaths, isInsideRoot, parseCopyManifest, shorten, UNREADABLE_MANIFEST } from "../../core/copy-manifest.ts";
import { createSessionScanner } from "../../core/session-scan.ts";
import type { AttachmentWeight } from "../../core/types.ts";
import { hostContract } from "./host-contract.ts";

const MAX_DIRECTORIES = 5000;
const MAX_DEPTH = 3;
const MAX_MANIFEST_BYTES = 5_000_000;
const MAX_PROBLEMS = 20;
const MAX_SKIPPED = 20;

// Walks the dated folders of <codexHome>/sessions, newest first, so the first match is the newest file.
async function findRollout(root: string, sessionId: string, signal: AbortSignal): Promise<string | null> {
  let visited = 0;
  const suffix = `-${sessionId}.jsonl`;
  async function walk(path: string, depth: number): Promise<string | null> {
    signal.throwIfAborted();
    visited += 1;
    if (visited > MAX_DIRECTORIES) {
      throw new Error("Поиск сессии просмотрел больше 5000 каталогов. Уточните каталог Codex в настройках.");
    }
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(suffix)) {
        return join(path, entry.name);
      }
      if (depth < MAX_DEPTH && entry.isDirectory() && /^\d{2,4}$/.test(entry.name)) {
        const found = await walk(join(path, entry.name), depth + 1);
        if (found !== null) return found;
      }
    }
    return null;
  }
  return walk(root, 0);
}

// Lines go to the scanner one by one; the file is never held in memory and has no size limit.
// A failure to open, a read error and an abort all reject, and the stream is closed on every exit.
async function scanFile(path: string, signal: AbortSignal): Promise<AttachmentWeight> {
  const scanner = createSessionScanner();
  const input = createReadStream(path, { encoding: "utf8", signal });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) scanner.pushLine(line);
    signal.throwIfAborted();
    return scanner.result();
  } finally {
    lines.close();
    input.destroy();
  }
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

type Found = { kind: "missing" } | { kind: "other" } | { kind: "file"; size: number };

// lstat: a link in place of a file is not a regular file.
async function inspect(path: string): Promise<Found> {
  try {
    const info = await lstat(path);
    return info.isFile() ? { kind: "file", size: info.size } : { kind: "other" };
  } catch {
    return { kind: "missing" };
  }
}

// The deepest existing ancestor is resolved through links; the missing rest is appended unchanged.
async function realResolve(path: string): Promise<string> {
  const rest: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...rest.reverse());
    } catch (error) {
      const parent = dirname(current);
      if (parent === current || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      rest.push(basename(current));
      current = parent;
    }
  }
}

function leavesRoot(rel: string): boolean {
  return isAbsolute(rel) || rel.split(sep)[0] === "..";
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && !leavesRoot(rel);
}

const OUTSIDE = "Путь вне хранилища треда: запись отклонена.";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async scanSession({ sessionId, codexHome }, { signal }) {
      const home = codexHome || process.env.CODEX_HOME || join(homedir(), ".codex");
      if (!isAbsolute(home)) throw new Error("Codex home must be an absolute path on the thread host.");
      const path = await findRollout(join(home, "sessions"), sessionId, signal);
      if (path === null) return { found: false, attachments: null };
      return { found: true, attachments: await scanFile(path, signal) };
    },

    async exists({ path }) {
      return { exists: (await fileSize(path)) !== null };
    },

    async writeText({ path, text, storageRoot }) {
      if (!isAbsolute(storageRoot) || !isAbsolute(path)) {
        throw new Error("Запись разрешена только по абсолютному пути внутри хранилища треда.");
      }
      const root = resolve(storageRoot);
      const target = resolve(path);
      if (!within(root, target)) throw new Error(OUTSIDE);
      // Containment is settled on the real location before anything is created.
      if (leavesRoot(relative(await realResolve(root), await realResolve(dirname(target))))) throw new Error(OUTSIDE);
      await mkdir(dirname(target), { recursive: true });
      const existing = await lstat(target).catch(() => null);
      if (existing?.isSymbolicLink()) throw new Error(OUTSIDE);
      await writeFile(target, text, "utf8");
      return { ok: true as const };
    },

    async verifyCopies({ manifestPath, oldRoot, newRoot }) {
      const unreadable = { ok: false, problems: [UNREADABLE_MANIFEST], skipped: [] };
      if (!isInsideRoot(newRoot, manifestPath)) return unreadable;
      let manifest;
      try {
        // lstat: a link or a directory in place of the manifest is not a manifest.
        const info = await lstat(manifestPath);
        if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return unreadable;
        manifest = parseCopyManifest(await readFile(manifestPath, "utf8"));
      } catch {
        return unreadable;
      }
      if (manifest === null) return unreadable;
      const problems: string[] = [];
      for (const item of manifest.copied) {
        // A path the check rejects is reported and never looked at.
        const rejected = checkManifestPaths({ copied: [item], skipped: [] }, oldRoot, newRoot);
        if (rejected.length > 0) {
          problems.push(...rejected);
          continue;
        }
        // The folder of the target is settled on its real location: a link inside the new storage
        // that leads into the old one must not pass.
        const realNew = await realResolve(newRoot);
        const realTarget = await realResolve(dirname(item.to)).catch(() => null);
        if (realTarget === null || !within(realNew, join(realTarget, basename(item.to)))) {
          problems.push(`Вне хранилища нового треда: ${shorten(item.to)}`);
          continue;
        }
        if ((await fileSize(item.from)) === null) problems.push(`Нет файла: ${shorten(item.from)}`);
        const copied = await inspect(item.to);
        if (copied.kind === "missing") problems.push(`Нет файла: ${shorten(item.to)}`);
        else if (copied.kind === "other") problems.push(`Не файл: ${shorten(item.to)}`);
        else if (copied.size !== item.bytes) problems.push(`Размер не совпал: ${shorten(item.to)}`);
      }
      problems.push(...checkManifestPaths({ copied: [], skipped: manifest.skipped }, oldRoot, newRoot));
      const shown = problems.slice(0, MAX_PROBLEMS);
      if (problems.length > MAX_PROBLEMS) shown.push(`и ещё ${problems.length - MAX_PROBLEMS}`);
      if (manifest.skipped.length > MAX_SKIPPED) {
        shown.push(`Не скопировано ещё каталогов: ${manifest.skipped.length - MAX_SKIPPED}`);
      }
      const skipped = manifest.skipped.slice(0, MAX_SKIPPED).map((item) => ({ path: shorten(item.path), bytes: item.bytes }));
      return { ok: shown.length === 0, problems: shown, skipped };
    },
  },
});
