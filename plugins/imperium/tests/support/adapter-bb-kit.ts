// P3C-06: собранный корень на настоящей одиночной базе и настроенный владелец. Ключ и подписи — из `src/ui/owner`.
import { expect } from "vitest";
import { startImperium, type ImperiumParts, type ImperiumStatus } from "../../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import { imperiumParts } from "../../src/composition/root.ts";
import type { Application } from "../../src/core/application/execute.ts";
import { createSnapshotLoader } from "../../src/core/application/ops/snapshot.ts";
import type { SubjectBoundary } from "../../src/core/application/transports/actor-resolution.ts";
import { publicKey, randomSeed } from "../../src/ui/owner/crypto.ts";
import { signApproval, type SignedCommand } from "../../src/ui/owner/sign-approval.ts";
import { OPEN_LAYERS } from "./ops-kit.ts";
import { bbOfSource } from "./p3c-repo-facts.ts";
import { fakeSource } from "./projects-kit.ts";
import { createTransportsHost, type TransportsHost, type TransportsHostOptions } from "./transports-host.ts";

const running: TransportsHost[] = [];
export const host = (storage?: TransportsHost["storageHost"], options?: TransportsHostOptions) => {
  const h = createTransportsHost(storage, options);
  running.push(h);
  return h;
};
export async function unloadAll(): Promise<void> {
  for (const h of running.splice(0)) await h.unload();
}

export const sql = (h: TransportsHost) => createHostSql(h.storageHost.storage).port;
export const meta = (h: TransportsHost, key: string) => sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])!.value;
export const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
export const KDF = { salt: "00112233445566778899aabbccddeeff", N: 131072, r: 8, p: 1 };
/** Слои профиля открыты, как после P6A-12: у корня до него роль пуста и предметных прав нет ни у кого. */
export const openLayers = createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) });

export interface Started {
  readonly h: TransportsHost;
  readonly application: Application;
  readonly boundary: SubjectBoundary;
  readonly status: () => ImperiumStatus;
}

/** Корень плагина и пробный участок: ему отдают приложение и границу этого запуска. */
export async function start(h: TransportsHost, parts: Partial<ImperiumParts> = {}): Promise<Started> {
  let application: Application | undefined;
  let boundary: SubjectBoundary | undefined;
  const imperium = await startImperium(h.bb, {
    ...imperiumParts,
    loadSnapshot: openLayers,
    reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
    ...parts,
    participants: [
      ...(parts.participants ?? imperiumParts.participants),
      { section: "probe", transports: (ctx) => ((application = ctx.application), void (boundary = ctx.boundary)) },
    ],
  });
  expect(imperium.status()).toMatchObject({ outcome: "ready" });
  return { h, application: application!, boundary: boundary!, status: imperium.status };
}

/** Проект `p1` с кампанией `c1` и ключ владельца в базе; подпись нужна только приёмке в режиме фразы. */
export async function owned(parts: Partial<ImperiumParts> = {}, options: TransportsHostOptions = {}) {
  const first = host();
  await start(first, parts);
  await settle();
  const seed = randomSeed();
  await first.unload();
  const port = sql(first);
  port.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, 1, 1, 'owner')",
    [publicKey(seed), JSON.stringify(KDF)],
  );
  port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'П', 1, 1, 'seed')");
  port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')");
  const source = fakeSource();
  const repo = bbOfSource(source, meta(first, "node_id"));
  const started = await start(host(first.storageHost, { repo, ...options }), { ...parts });
  let n = 0;
  const command = (name: string, over: Partial<SignedCommand> = {}) => ({
    command_id: `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`, name, scope: {}, payload: {}, issued_at: Date.now(), correlation_id: "c",
    ...over,
  });
  const proofOf = (body: SignedCommand) => signApproval(body, seed, {
    credentialId: "owner-1", clusterId: meta(started.h, "instance_uuid"), nodeId: meta(started.h, "node_id"), now: Date.now(),
  });
  /** `execute` в обход транспорта, с настоящей подписью этой команды. */
  const run = (body: ReturnType<typeof command>) => {
    const issued = started.boundary.evidence("rpc", { proof: proofOf(body) });
    if (!issued.ok) throw new Error(issued.error.code);
    return started.application.execute(body, issued.evidence);
  };
  /** Вызов панели через RPC с подписью этой команды. */
  const signed = (name: string, over: Partial<SignedCommand> = {}, signal?: AbortSignal) => {
    const body = command(name, over);
    const { command_id, scope, payload, expected_rev, correlation_id } = body;
    return started.h.callRpc(name, {
      command_id, scope, payload, correlation_id, ...(expected_rev === undefined ? {} : { expected_rev }), owner_proof: proofOf(body),
    }, { kind: "client" }, signal);
  };
  return { ...started, seed, source, command, proofOf, run, signed };
}

/** Задача `t1` с действующей попыткой `a1` в треде; провайдер треда — от хоста. */
export function seedExecutor(t: { h: TransportsHost }, providerId = "claude-code"): string {
  const threadId = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId });
  const node = meta(t.h, "node_id");
  const port = sql(t.h);
  port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 'as1', 'a1', 1, 1, 'seed')");
  port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')", [node]);
  port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, 'running', ?, ?, 1, 1, 'seed')", [node, node, threadId]);
  return threadId;
}
