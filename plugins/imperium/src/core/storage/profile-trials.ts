import { profileTrial, type ProfileTrial, type TrialPair } from "../domain/profile-trial.ts";
import { readSource } from "./profiles.ts";
import { putMeta } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export const ACTIVE_PROFILE_TRIAL = "profile-trial-active";
const ACTIVE = ACTIVE_PROFILE_TRIAL;
const record = (id: string) => "profile-trial:" + id;
const last = (hash: string) => "profile-trial-key:" + hash;
const roleKey = (roleId: string) => "profile-trial-role:" + roleId;
const cleanup = (id: string) => "profile-trial-cleanup:" + id;
const late = (id: string) => "profile-trial-late:" + id;
const valueOf = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;
const stamp = (now: number) => ({ now, createdBy: "profile-trial" });

export function readTrial(reader: SqlReader, id: string): ProfileTrial | undefined {
  const value = valueOf(reader, record(id));
  return value === undefined ? undefined : profileTrial.parse(JSON.parse(value));
}

export function activeTrial(reader: SqlReader): ProfileTrial | undefined {
  const id = valueOf(reader, ACTIVE);
  return id === undefined ? undefined : readTrial(reader, id);
}

export function trialForHash(reader: SqlReader, hash: string): ProfileTrial | undefined {
  const id = valueOf(reader, last(hash));
  return id === undefined ? undefined : readTrial(reader, id);
}

export function lastTrialForRole(reader: SqlReader, roleId: string): ProfileTrial | undefined {
  const id = valueOf(reader, roleKey(roleId));
  return id === undefined ? undefined : readTrial(reader, id);
}

export function updateTrial(tx: Tx, trial: ProfileTrial, now: number): void {
  putMeta(tx, record(trial.id), JSON.stringify(trial), stamp(now));
}

export function reserveTrial(tx: Tx, trial: ProfileTrial): void {
  updateTrial(tx, trial, trial.startedAt);
  putMeta(tx, ACTIVE, trial.id, stamp(trial.startedAt));
  putMeta(tx, last(trial.hash), trial.id, stamp(trial.startedAt));
  if (trial.roleId !== undefined) putMeta(tx, roleKey(trial.roleId), trial.id, stamp(trial.startedAt));
}

export function finishTrial(tx: Tx, trial: ProfileTrial, now: number): void {
  updateTrial(tx, { ...trial, finishedAt: now }, now);
  tx.run("DELETE FROM meta WHERE key = ? AND value = ?", [ACTIVE, trial.id]);
  if (trial.threadId !== undefined) putMeta(tx, cleanup(trial.id), trial.id, stamp(now));
}

export const pendingTrialCleanup = (reader: SqlReader): readonly string[] =>
  reader.all<{ value: string }>("SELECT value FROM meta WHERE key >= 'profile-trial-cleanup:' AND key < 'profile-trial-cleanup;' ORDER BY updated_at LIMIT 8").map(({ value }) => value);

export const finishTrialCleanup = (tx: Tx, id: string): void => { tx.run("DELETE FROM meta WHERE key = ?", [cleanup(id)]); };

export function deferLateTrial(tx: Tx, id: string, now: number): void {
  putMeta(tx, late(id), id, stamp(now));
}

/** После снятия намерения сверяем старейшую запись, чтобы одна пропажа не задерживала остальные. */
export function nextLateTrial(reader: SqlReader, before: number): ProfileTrial | undefined {
  const row = reader.get<{ value: string }>(
    "SELECT value FROM meta WHERE key >= 'profile-trial-late:' AND key < 'profile-trial-late;' AND updated_at <= ? ORDER BY updated_at, key LIMIT 1", [before],
  );
  return row === undefined ? undefined : readTrial(reader, row.value);
}

export function finishLateTrial(tx: Tx, trial: ProfileTrial, now: number): void {
  tx.run("DELETE FROM meta WHERE key = ?", [late(trial.id)]);
  if (trial.threadId !== undefined) putMeta(tx, cleanup(trial.id), trial.id, stamp(now));
}

type PairRow = { revision_id: string; host_id: string; provider_id: string; model_id: string };
const PAIR_LIMIT = 12;

/** Реально запускавшаяся пара идёт первой, за ней опубликованные кандидаты. */
export function trialPairs(reader: SqlReader, roleId: string, nodeId: string): TrialPair[] {
  const applied = reader.all<PairRow>(
    `SELECT s.revision_id, a.host_id, a.provider_id, a.model AS model_id
       FROM execution_attempt a JOIN assignment n ON n.id = a.assignment_id
       JOIN agent_profile_revision_source s ON s.revision_id = n.profile_revision_id
       WHERE s.role_id = ? AND a.node_id = ? AND a.thread_id IS NOT NULL AND a.model IS NOT NULL
         AND a.provider_id IS NOT NULL AND a.host_id IS NOT NULL ORDER BY a.created_at DESC LIMIT ?`, [roleId, nodeId, PAIR_LIMIT]);
  const published = reader.all<PairRow>(
    `SELECT s.revision_id, s.host_id, s.provider_id, s.model_id
       FROM agent_profile_revision_source s JOIN agent_profile p ON p.current_published_rev = s.revision_id
       WHERE s.role_id = ? AND p.archived = 0 ORDER BY p.updated_at DESC, p.id LIMIT ?`, [roleId, PAIR_LIMIT]);
  return [...applied, ...published].map((row) => ({
    hostId: row.host_id, model: { modelId: row.model_id, providerId: row.provider_id },
    tools: readSource(reader, row.revision_id)?.tools ?? [],
  }));
}
