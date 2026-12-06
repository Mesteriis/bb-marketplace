import { activityRow } from "../../../core/workspace/activity.ts";
import { z } from "zod";

const lowercaseUuid = z.uuidv4().refine(value => value === value.toLowerCase());
export const snapshotId = lowercaseUuid;
export const targetId = lowercaseUuid;
const empty = z.strictObject({});
const selectedSnapshot = z.strictObject({ snapshotId });
const snapshot = selectedSnapshot.extend({ capturedAt: z.iso.datetime() });
const profile = z.strictObject({ targetId });
const status = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("idle") }),
  selectedSnapshot.extend({ state: z.literal("running") }),
  /** `notes` — what the copy left out (a broken row of the move log), safe text of Ledger's own. */
  selectedSnapshot.extend({ state: z.literal("saved"), notes: z.array(z.string().max(500)).max(10).optional() }),
  selectedSnapshot.extend({
    state: z.literal("failed"), code: z.enum(["snapshot", "key", "size", "vault"]), retry: z.boolean(),
  }),
]);
export type SafeBackupStatus = z.infer<typeof status>;

const git = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("unavailable") }),
  z.strictObject({ state: z.literal("ready") }),
  selectedSnapshot.extend({ state: z.literal("synced") }),
  selectedSnapshot.extend({ state: z.literal("failed") }),
]);
export type BackupGitState = z.infer<typeof git>;

const target = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("unavailable") }),
  z.strictObject({ state: z.literal("occupied") }),
  z.strictObject({ state: z.literal("empty"), id: targetId, label: z.string().min(1).max(120) }),
]);
export type BackupTargetState = z.infer<typeof target>;

export const backupRpcContract = {
  "backup.activity": { input: empty, output: activityRow.array() },
  "backup.list": { input: empty, output: z.array(snapshot) },
  "backup.status": { input: empty, output: z.strictObject({ status, git, target }) },
  "backup.save": { input: empty, output: status },
  "backup.retry": { input: empty, output: status },
  "backup.sync": { input: selectedSnapshot, output: git },
  "backup.preview": {
    input: selectedSnapshot,
    output: snapshot.extend({ bytes: z.int().positive(), counts: z.record(z.string(), z.int().nonnegative()) }),
  },
  "backup.restore": { input: selectedSnapshot.extend(profile.shape).extend({ confirmedSnapshotId: snapshotId }), output: profile },
  "backup.openRestored": { input: profile, output: profile },
};
