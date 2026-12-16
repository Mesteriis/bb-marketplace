import type { DigestEntry } from "./digest.ts";

export type TransferStep = "asking-old" | "spawning" | "waiting-copy" | "archived" | "moved" | "failed";

export interface TransferState {
  threadId: string;
  step: TransferStep;
  route: "old-agent" | "new-agent";
  newThreadId: string | null;
  handoffPath: string | null;
  digestPath: string | null;
  blockedBy: string[];
  error: string | null;
  startedAt: number;
  copyDeadlineAt: number | null;
}

export interface ThreadInfo {
  id: string;
  title: string;
  busy: boolean;
  failed: boolean;
  projectId: string;
  environmentId: string;
  providerId: string;
  model: string | null;
  parentThreadId: string | null;
  sectionId: string | null;
  hostId: string;
  storageRoot: string;
}

export interface SpawnArgs {
  projectId: string;
  environmentId: string;
  providerId: string;
  model: string | null;
  title: string;
  prompt: string;
  parentThreadId: string | null;
  sectionId: string | null;
}

export interface CopyVerification {
  ok: boolean;
  problems: string[];
  skipped: { path: string; bytes: number }[];
}

export interface ThreadsPort {
  get(threadId: string): Promise<ThreadInfo>;
  sendPrompt(threadId: string, text: string): Promise<void>;
  waitIdle(threadId: string, timeoutMs: number): Promise<"idle" | "failed" | "timeout">;
  stop(threadId: string): Promise<void>;
  spawn(args: SpawnArgs): Promise<{ threadId: string }>;
  children(threadId: string): Promise<string[]>;
  reparent(childId: string, parentId: string): Promise<void>;
  environmentThreads(environmentId: string): Promise<string[]>;
  /** Threads BB archives together with the given one (experimental_listCascade, action "archive"). */
  archiveCascade(threadId: string): Promise<string[]>;
  archive(threadId: string): Promise<void>;
  digestEntries(threadId: string): Promise<DigestEntry[]>;
}

export interface FilesPort {
  exists(hostId: string, path: string): Promise<boolean>;
  writeText(hostId: string, path: string, text: string): Promise<void>;
  verifyCopies(hostId: string, manifestPath: string, oldRoot: string, newRoot: string): Promise<CopyVerification>;
}

export interface TransferStore {
  load(threadId: string): Promise<TransferState | null>;
  save(state: TransferState): Promise<void>;
}

export interface TransferPorts {
  threads: ThreadsPort;
  files: FilesPort;
  store: TransferStore;
  now(): number;
  autoArchive: boolean;
}
