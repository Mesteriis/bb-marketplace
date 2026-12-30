// Плагин «как после установки» на настоящих слоях прав и путь задачи до проверки: общий мир сквозных тестов без
// ритуалов (T1547) и подтверждения приёмки (T1556).
import { createHash } from "node:crypto";
import { expect, vi } from "vitest";
import { imperiumParts } from "../../src/composition/root.ts";
import type { ImperiumParts } from "../../src/adapters/bb/imperium-start.ts";
import { publicKey, randomSeed } from "../../src/ui/owner/crypto.ts";
import { host, KDF, meta, settle, sql, start } from "./adapter-bb-kit.ts";
import { bbOfSource, OWN_HOST } from "./p3c-repo-facts.ts";
import { fakeSource } from "./projects-kit.ts";
import type { TransportsHost, TransportsHostOptions } from "./transports-host.ts";
import { shownPayload } from "./shown-payload.ts";

export const REAL = { loadSnapshot: imperiumParts.loadSnapshot };
const MODEL = "claude-sonnet-5-6";
const PERMISSIONS = ["task.view", "result.report", "task.update", "review.request"];
const FILES: Record<string, string> = { "/w/t1/REPORT.md": "Готово" };

const HOSTS = {
  list: async () => [{ id: OWN_HOST }],
  providerCliStatus: async () => ({ "claude-code": { installed: true } }),
  get: async () => ({ id: OWN_HOST, os: { version: "15.0" } }),
  pathsExist: async ({ paths }: { paths: string[] }) => ({ existence: Object.fromEntries(paths.map((path) => [path, true])) }),
};

/** Чтения host, нужные пуску, проверке и приёмке. */
export const HOST_OPTIONS: TransportsHostOptions = {
  getThread: async (read) => ({ ...(await read()), environmentId: "env1" }),
  areas: {
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: [{ model: MODEL }], modelLoadError: null }) },
    skills: { list: async () => ({ skills: [] }) },
    hosts: HOSTS,
    environments: { get: async () => ({ hostId: OWN_HOST, path: "/w/t1" }) },
    files: {
      read: async ({ path }: { path: string }) => {
        const content = FILES[path];
        if (content === undefined) throw Object.assign(new Error("not found"), { status: 404, code: "ENOENT" });
        const bytes = Buffer.from(content, "utf8");
        return { path, content, contentEncoding: "utf8", sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
      },
    },
    system: {
      version: async () => ({ currentVersion: "0.52.0" }),
      executionOptions: async ({ providerId }: { providerId?: string }) => (providerId === undefined
        ? { providers: [{ id: "claude-code", available: true }], models: [], modelLoadError: null }
        : { providers: [], models: [{ id: MODEL, model: MODEL }], modelLoadError: null }),
    },
  },
};

export const ownerKeyRow = (h: TransportsHost) => sql(h).run(
  "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, 1, 1, 'owner')",
  [publicKey(randomSeed()), JSON.stringify(KDF)],
);

/** Плагин на своей базе; `withKey` — база владельца с уже настроенным ключом подписи. Настроек плагина никто не менял. */
export async function installed(withKey: boolean, parts: Partial<ImperiumParts> = {}) {
  const first = host();
  await start(first, { ...REAL, ...parts });
  await settle();
  await first.unload();
  if (withKey) ownerKeyRow(first);
  // Двойник репозитория подменяет всю область `hosts`: возвращаем ей чтения пуска.
  const facts = bbOfSource(fakeSource(), meta(first, "node_id"));
  const repo = { ...facts, sdk: { ...facts.sdk, hosts: HOSTS as never } };
  const { h } = await start(host(first.storageHost, { ...HOST_OPTIONS, repo }), { ...REAL, ...parts });
  await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM host_environment")).not.toEqual([]));
  let commands = 0;
  /** Команда панели без `owner_proof`. */
  const command = (name: string, over: { scope?: object; payload?: object; expected_rev?: number; owner_proof?: unknown } = {}) =>
    h.callRpc(name, { command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, scope: {}, payload: {}, correlation_id: "c", ...over });
  return { h, command, node: meta(h, "node_id") };
}

export type Installed = Awaited<ReturnType<typeof installed>>;
export const taskRow = (h: TransportsHost, id: string) => sql(h).get<{ phase: string; rev: number }>("SELECT phase, rev FROM task WHERE id = ?", [id])!;
export const ok = (answer: unknown) => {
  expect(answer).toMatchObject({ status: "ok" });
  return answer as { entity_refs: { type: string; id: string }[] };
};
export const refId = (answer: { entity_refs: { type: string; id: string }[] }, type: string) => answer.entity_refs.find((ref) => ref.type === type)!.id;

/** Привязка, кампания, агент и две задачи с назначением в `ready`. */
export async function prepared({ h, command, node }: Installed) {
  ok(await command("project.bind", { payload: { new_project_name: "Проект", node_id: node, bb_project_id: "bbp1" }, expected_rev: 0 }));
  const project = sql(h).get<{ id: string }>("SELECT id FROM project")!.id;
  const campaign = refId(ok(await command("campaign.create", { scope: { project }, payload: {
    title: "Первая", goal: "Цель", basis: "T1547",
    contract: { purpose: "П", scenarios: ["С"], configurations: [], delivery: "Файл", authority: "Владелец", exclusions: [], acceptance: ["Файл есть"] },
    requirement: { code: "R-1", text: "Отчёт лежит в REPORT.md" },
  } })), "campaign");
  const role = refId(ok(await command("role.create", { payload: { name: "Инженер", department: "mechanicus", permissions: PERMISSIONS } })), "agent_role");
  const created = ok(await command("profile.create", { payload: {
    name: "Магос", role_id: role, model: { provider_id: "claude-code", model_id: MODEL }, tools: ["result.report", "task.transition"], host_id: OWN_HOST,
  } }));
  const publication = { profile_id: refId(created, "agent_profile"), revision_id: refId(created, "agent_profile_revision") };
  const asked = await command("profile.publish", { payload: publication, expected_rev: 1 });
  expect(asked).toMatchObject({ error: { code: "grant_expand_required" } });
  const { content_hash, widened_json } = asked.error.params;
  ok(await command("profile.publish", { payload: { ...publication, grant: { content_hash, widened: JSON.parse(widened_json) } }, expected_rev: 1 }));

  const tasks: string[] = [];
  for (const title of ["Задача", "Чужая задача"]) {
    const task = refId(ok(await command("task.create", { scope: { project, campaign }, payload: { title } })), "task");
    const scope = { project, campaign, task };
    const send = async (name: string, payload: object) => ok(await command(name, { scope, payload, expected_rev: taskRow(h, task).rev }));
    await send("criteria.modify", { change: "add", text: "Файл REPORT.md есть", check: { path: "REPORT.md", expect: { kind: "exists" } } });
    await send("task.transition", { to: "analysis" });
    await send("task.transition", { to: "ready" });
    await send("task.assign", { profile_revision_id: publication.revision_id, assignee_node_id: node, assignee_host_id: OWN_HOST });
    tasks.push(task);
  }
  return { project, campaign, tasks: tasks as [string, string] };
}

/** Первая задача: пуск, отчёт и сдача инструментами исполнителя, проверка и подтверждение проверки; осталась приёмка. */
export async function checked(world: Installed) {
  const { h, command } = world;
  const { project, campaign, tasks: [mine, other] } = await prepared(world);
  const scope = { project, campaign, task: mine };
  const send = async (name: string, payload: object = {}) => ok(await command(name, {
    scope, payload: name === "task.accept" ? { ...shownPayload(sql(h), mine), ...payload } : payload, expected_rev: taskRow(h, mine).rev,
  }));
  await send("attempt.start");
  await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM execution_attempt WHERE thread_id IS NOT NULL")).toHaveLength(1));
  const threadId = sql(h).get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!.thread_id;
  const tool = async (name: string, args: unknown) => JSON.parse((await h.callTool(name, args, { threadId })).content[0].text);
  expect(await tool("imperium_result_report", { scope: { task: mine }, payload: { result: "pass" } })).toMatchObject({ status: "ok" });
  expect(await tool("imperium_task_transition", { scope: { task: mine }, payload: { to: "review" } })).toMatchObject({ status: "ok" });
  await send("check.run");
  await send("review.verify", { result: "pass" });
  return { project, campaign, mine, other, scope, send, tool };
}
