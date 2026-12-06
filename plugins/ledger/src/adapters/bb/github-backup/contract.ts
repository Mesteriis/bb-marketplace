import { z } from "zod";
import { backupFailureReason } from "./failure.ts";

export const githubBackupSchedule = "0 3 * * *";
const empty = z.strictObject({});
export const githubBackupRecord = z.strictObject({
  id: z.uuidv4(),
  startedAt: z.iso.datetime(),
  status: z.enum(["running", "uploaded", "snapshot_failed", "upload_failed", "interrupted"]),
  commit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  /** Why it failed: a safe code (with the size or the HTTP status); absent in records of earlier versions. */
  reason: backupFailureReason.optional(),
  /** Where the copy lies: its release (records of earlier versions have a `commit` of `snapshots/automatic/` instead). */
  release: z.strictObject({ tag: z.string().regex(/^ledger-auto-\d{8}T\d{6}Z-[0-9a-f-]{36}$/), sizeBytes: z.int().nonnegative(),
    /** `unchecked` — GitHub gave no SHA-256 (or another format): checked by its size only. */
    hash: z.literal("unchecked").optional() }).optional(),
  /**
   * The clean-up after a successful copy: `done`, `delete_failed` (some copies left, the next run tries again) or
   * `list_failed` (the releases could not be read, nothing deleted) or `hash_unchecked` (the copy's hash not checked:
   * nothing old is deleted on it). It never makes the run failed.
   */
  cleanup: z.strictObject({ code: z.enum(["done", "delete_failed", "list_failed", "hash_unchecked"]), deleted: z.int().nonnegative(), failed: z.int().nonnegative() }).optional(),
});
export const githubBackupHistory = z.array(githubBackupRecord).max(50);
export const githubBackupContract = {
  "backup.githubHistory": {
    input: empty, output: z.strictObject({ enabled: z.boolean(), records: githubBackupHistory }),
  },
  "backup.githubRun": { input: empty, output: githubBackupRecord },
};
