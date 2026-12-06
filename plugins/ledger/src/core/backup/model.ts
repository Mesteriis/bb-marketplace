export type BackupPreview = {
  snapshotId: string;
  capturedAt: string;
  bytes: number;
  counts: Readonly<Record<string, number>>;
};

export type BackupStatus =
  | { state: "idle" }
  | { state: "running"; snapshotId: string }
  | { state: "saved"; snapshotId: string; commit: string }
  | { state: "failed"; snapshotId: string; code: "snapshot" | "key" | "size" | "vault"; retry: boolean };
