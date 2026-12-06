// Builds the core's dependency sets from a database and the host API. The
// server and the wiring tests both use it, so what the tests exercise is what
// runs: in particular no fetch is injected (Jira calls use the global fetch).
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BoardDeps, CommentDeps, ConnectionDeps, LifecycleDeps, SyncDeps, TransitionDeps, WorklogDeps } from "../../core/index.ts";
import { createProjectProvider, createRunSpawner, createThreadActivityProbe, createWorklogSink } from "./bb-lifecycle.ts";
import { createCommentDraftStore } from "./comment-draft-store.ts";
import { createCredentialStore } from "./credential-store.ts";
import { createLifecycleStore } from "./lifecycle-store.ts";
import { createSqliteStore } from "./sqlite-store.ts";
import { createWriteLog } from "./write-log.ts";

export function composeDeps(bb: BbPluginApi, db: Database.Database, vaultKey: string) {
  const store = createSqliteStore(db);
  const credentials = createCredentialStore(db, vaultKey);
  const clock = { now: () => new Date() };
  const idgen = { newId: () => randomUUID() };
  const boardDeps: BoardDeps = { store, idgen, clock };
  const connectionDeps: ConnectionDeps = { store, credentials, idgen, clock };
  const writeLog = createWriteLog(db);
  const syncDeps: SyncDeps = { store, credentials, idgen, clock, writeLog } as SyncDeps;
  const commentDeps: CommentDeps = { ...syncDeps, drafts: createCommentDraftStore(db), log: writeLog };
  const lifecycleDeps: LifecycleDeps = {
    store,
    lifecycle: createLifecycleStore(db),
    projects: createProjectProvider(bb),
    runSpawner: createRunSpawner(bb),
    worklogs: createWorklogSink(syncDeps),
    threads: createThreadActivityProbe(bb),
    credentials,
    clock,
    idgen,
    writeLog,
  };
  const worklogDeps: WorklogDeps = { ...lifecycleDeps, log: writeLog };
  const transitionDeps: TransitionDeps = { ...syncDeps, log: writeLog };
  return { store, credentials, clock, idgen, boardDeps, connectionDeps, writeLog, syncDeps, commentDeps, lifecycleDeps, worklogDeps, transitionDeps };
}
