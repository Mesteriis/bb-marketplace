export type BackupPreview = {
  snapshotId: string;
  capturedAt: string;
  bytes: number;
  counts: Readonly<Record<string, number>>;
};

export type BackupStatus =
  | { state: "idle" }
  | { state: "running"; snapshotId: string }
  /** `notes` — what the run left out and why (a broken row of the move log), the copy taken all the same. */
  | { state: "saved"; snapshotId: string; commit: string; notes?: string[] }
  | { state: "failed"; snapshotId: string; code: "snapshot" | "key" | "size" | "vault"; retry: boolean };
