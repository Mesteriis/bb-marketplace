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
});
export const githubBackupHistory = z.array(githubBackupRecord).max(50);
export const githubBackupContract = {
  "backup.githubHistory": {
    input: empty, output: z.strictObject({ enabled: z.boolean(), records: githubBackupHistory }),
  },
  "backup.githubRun": { input: empty, output: githubBackupRecord },
};
