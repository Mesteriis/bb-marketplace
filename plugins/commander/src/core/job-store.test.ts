import { expectTypeOf, test } from "vitest";
import type { Checkpoint, CommitIntent, JobStore } from "./job-store.ts";
import type { WriteSession } from "./provider.ts";
import type { ResourcePath } from "./path.ts";
import type { Fingerprint, JobState, OperationJob } from "./model.ts";

test("JobStore exposes a state CAS and the last checkpoint for one item", () => {
  expectTypeOf<JobStore["update"]>().parameters.toEqualTypeOf<[
    string,
    Partial<Pick<OperationJob, "state" | "progress" | "currentItem" | "pendingConflict" | "items" | "error" | "updatedAt" | "awaitsOwner">>,
    JobState,
  ]>();
  expectTypeOf<JobStore["update"]>().returns.toEqualTypeOf<Promise<boolean>>();
  expectTypeOf<JobStore["lastCheckpoint"]>().toEqualTypeOf<
    (jobId: string, itemIndex: number) => Promise<Checkpoint | null>
  >();
  expectTypeOf<Checkpoint>().toEqualTypeOf<{
    jobId: string;
    itemIndex: number;
    phase: "prepared" | "copying" | "committed" | "verified" | "source_removed";
    bytesDone: string;
    tempPath: ResourcePath | null;
    tempFingerprint?: Fingerprint;
    via?: "rename" | "copy";
    targetPath: ResourcePath | null;
    expectTarget: Fingerprint | "absent" | null;
    expectTargetProof?: "version" | "sha" | "none";
    verified: { size: string; sha256?: string } | null;
    committed?: Fingerprint;
    sourceHash?: string;
    writing?: { offset: string; length: number };
    cleanup?: { tempPath: ResourcePath; tempFingerprint: Fingerprint };
    commitIntent?: CommitIntent;
  }>();
});

test("a temp WriteSession exposes a stable temporary resource path; a direct one an upload id and no tempPath", () => {
  expectTypeOf<Pick<Extract<WriteSession, { kind: "temp" }>, "tempPath">>().toEqualTypeOf<{
    readonly tempPath: ResourcePath;
  }>();
  expectTypeOf<Extract<WriteSession, { kind: "direct" }>["uploadId"]>().toEqualTypeOf<string | null>();
  expectTypeOf<WriteSession["kind"]>().toEqualTypeOf<"temp" | "direct">();
  expectTypeOf<"tempPath" extends keyof Extract<WriteSession, { kind: "direct" }> ? true : false>().toEqualTypeOf<false>();
});
