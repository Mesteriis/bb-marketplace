/**
 * What BB itself holds: terminals of idle threads, and stored files BB's own
 * storage scan found removable. Both are removed through `bb`'s commands,
 * so BB's rules decide what is safe.
 *
 * A dev server started with `bb dev-servers start` runs in a thread terminal
 * and is listed here by its name; one started detached is a thread process
 * (cleanup/threads.ts).
 */
import { z } from "zod";
import type { CleanupRow } from "../../../core/cleanup-plan";
import type { RunCommand } from "../run-command";
import { type CleanupSource, type IdleThread, failureText, parseJson, runAny, runOk } from "./source";

/** Idle threads looked at per plan; the rest wait for the next one. */
const MAX_THREADS = 40;
const TERMINAL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const HOST_ID = /^host_[A-Za-z0-9]{4,64}$/;

const sessionsSchema = z.object({
  sessions: z.array(z.object({ id: z.string().regex(TERMINAL_ID), title: z.string().nullish(), status: z.string() })),
});

export function createTerminalsSource(run: RunCommand, bb: string, idleThreads: () => Promise<IdleThread[]>): CleanupSource {
  return {
    kind: "terminals",
    async collect() {
      let threads: IdleThread[];
      try {
        threads = (await idleThreads()).slice(0, MAX_THREADS);
      } catch {
        return { kind: "terminals", unavailable: "BB's threads could not be listed.", rows: [] };
      }
      const rows: CleanupRow[] = [];
      for (const thread of threads) {
        const listed = await runOk(run, bb, ["terminal", "list", "--thread", thread.id, "--json"]);
        const parsed = listed === null ? null : sessionsSchema.safeParse(parseJson(listed.stdout));
        if (parsed === null || !parsed.success) continue;
        for (const session of parsed.data.sessions) {
          rows.push({
            id: `terminal:${session.id}`,
            kind: "terminals",
            title: session.title?.trim() || session.id,
            detail: `${thread.title} · ${session.status}`,
            bytes: null,
            preselected: false,
            skipped: null,
            // A terminal that exited or restarted since is no longer the one shown.
            fingerprint: `${thread.id}:${session.status}`,
          });
        }
      }
      return { kind: "terminals", unavailable: null, rows };
    },
    async apply(row) {
      const id = row.id.slice("terminal:".length);
      if (!row.id.startsWith("terminal:") || !TERMINAL_ID.test(id)) return { ok: false, detail: "Not a terminal this plan listed." };
      const result = await runAny(run, bb, ["terminal", "close", id, "--json"]);
      if (result === null || result.code !== 0) return { ok: false, detail: failureText(result) };
      return { ok: true, detail: null };
    },
  };
}

const usageSchema = z.object({
  hosts: z.array(
    z.object({
      hostId: z.string().regex(HOST_ID),
      report: z
        .object({
          scannedAt: z.number().nullish(),
          orphanBytes: z.number().nonnegative().default(0),
          orphanCount: z.number().nonnegative().default(0),
          archivedFiles: z.object({ threadCount: z.number().nonnegative(), bytes: z.number().nonnegative() }).nullish(),
        })
        .nullish(),
    }),
  ),
});

const COMMANDS = { orphans: "remove-orphans", archived: "clear-archived-files" } as const;
/** How long a fresh scan may take before the removal is given up: 30 looks, 2 s apart. */
const SCAN_LOOKS = 30;
const SCAN_WAIT_MS = 2_000;

/**
 * `wait` pauses between looks at a scan in progress. BB's removal commands
 * act on what is there now, not on the scan that was shown, so each removal
 * first asks BB for a fresh scan and goes ahead only if it shows the same.
 */
export function createStorageSource(
  run: RunCommand,
  bb: string,
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, SCAN_WAIT_MS)),
): CleanupSource {
  async function usage() {
    const read = await runOk(run, bb, ["storage", "usage"], 30_000);
    const parsed = read === null ? null : usageSchema.safeParse(parseJson(read.stdout));
    return parsed === null || !parsed.success ? null : parsed.data.hosts;
  }
  const fingerprints = (report: { orphanCount: number; orphanBytes: number; archivedFiles?: { threadCount: number; bytes: number } | null }) => ({
    orphans: `${report.orphanCount}:${report.orphanBytes}`,
    archived: `${report.archivedFiles?.threadCount ?? 0}:${report.archivedFiles?.bytes ?? 0}`,
  });
  /** Null when a scan newer than the one shown confirms the row; otherwise why not. */
  async function recheck(hostId: string, what: "orphans" | "archived", shown: string): Promise<string | null> {
    const before = (await usage())?.find((host) => host.hostId === hostId)?.report?.scannedAt ?? 0;
    if ((await runOk(run, bb, ["storage", "usage", "--machine", hostId, "--rescan"], 30_000)) === null) {
      return "BB could not start a fresh storage scan.";
    }
    for (let look = 0; look < SCAN_LOOKS; look += 1) {
      await wait();
      const report = (await usage())?.find((host) => host.hostId === hostId)?.report;
      if (report == null || (report.scannedAt ?? 0) <= before) continue;
      return fingerprints(report)[what] === shown ? null : "A fresh scan shows something else; check again.";
    }
    return "BB did not finish a fresh storage scan in time; check again.";
  }
  return {
    kind: "storage",
    async collect() {
      const hosts = await usage();
      if (hosts === null) {
        return { kind: "storage", unavailable: "BB's storage usage could not be read.", rows: [] };
      }
      const rows: CleanupRow[] = [];
      for (const host of hosts) {
        const report = host.report;
        if (report == null) continue;
        const scanned = report.scannedAt == null ? "BB's last scan" : `BB's scan of ${new Date(report.scannedAt).toISOString().slice(0, 10)}`;
        if (report.orphanCount > 0) {
          rows.push({
            id: `storage:orphans:${host.hostId}`,
            kind: "storage",
            title: `Orphaned thread storage (${report.orphanCount})`,
            detail: `Storage no thread owns, from ${scanned}.`,
            bytes: report.orphanBytes,
            preselected: true,
            skipped: null,
            fingerprint: fingerprints(report).orphans,
          });
        }
        const archived = report.archivedFiles;
        if (archived != null && archived.bytes > 0) {
          rows.push({
            id: `storage:archived:${host.hostId}`,
            kind: "storage",
            title: `Files of ${archived.threadCount} archived threads`,
            detail: `Every stored file of archived, stopped, unpinned threads, from ${scanned}.`,
            bytes: archived.bytes,
            preselected: false,
            skipped: null,
            fingerprint: fingerprints(report).archived,
          });
        }
      }
      return { kind: "storage", unavailable: null, rows };
    },
    async apply(row) {
      const [prefix, what, hostId] = row.id.split(":");
      if (prefix !== "storage" || !(what === "orphans" || what === "archived") || hostId === undefined || !HOST_ID.test(hostId)) {
        return { ok: false, detail: "Not a storage row this plan listed." };
      }
      const changed = await recheck(hostId, what, row.fingerprint);
      if (changed !== null) return { ok: false, detail: changed };
      const result = await runAny(run, bb, ["storage", COMMANDS[what], "--machine", hostId, "--yes"], 5 * 60_000);
      if (result === null || result.code !== 0) return { ok: false, detail: failureText(result) };
      return { ok: true, detail: null };
    },
  };
}
