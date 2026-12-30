// Быстрый запуск берёт только то, что Империум умеет запустить: первым в каталоге BB может стоять чужой провайдер.
import { expect, it, vi } from "vitest";
import type { AgentView } from "../../core/application/view/roster-read.ts";
import type { QuickPorts } from "../ports.ts";
import { commandIds } from "../command-id.ts";
import { executorOf, makeAgent, type OwnExecutor } from "./quick-executor.ts";

const ACP_CODEX = { providerId: "acp-codex-acp", modelId: "gpt-6.3-astra" };
const OPUS = { providerId: "claude-code", modelId: "claude-opus-5-6" };
const SONNET = { providerId: "claude-code", modelId: "claude-sonnet-5-6" };

async function modelTaken(models: readonly { providerId: string; modelId: string }[] | null, allowed: readonly string[] = ["claude-code", "codex"]) {
  const createAgent = vi.fn(async (_body: { model: unknown }, _id: string) => ({ ok: true as const, id: "a1", rev: 1 }));
  const roster = { models: async () => models, agents: async () => [], createAgent };
  await makeAgent({ roster, allowedProviders: async () => allowed } as unknown as QuickPorts, commandIds(), {}, "r1");
  return createAgent.mock.calls[0]?.[0].model;
}

it("чужой провайдер стоит первым — берётся модель Claude Code", async () => {
  expect(await modelTaken([ACP_CODEX, SONNET])).toEqual(SONNET);
});

it("из моделей Claude Code берётся Sonnet, а без него — первая", async () => {
  expect(await modelTaken([ACP_CODEX, OPUS, SONNET])).toEqual(SONNET);
  expect(await modelTaken([ACP_CODEX, OPUS])).toEqual(OPUS);
});

/** Каталог приходит по алфавиту провайдеров и моделей (`view.models`), а не в порядке BB. */
const catalog = (...ids: string[]) => [
  { providerId: "acp-claude-acp", modelId: "default" }, ...ids.map((modelId) => ({ providerId: "claude-code", modelId })), ACP_CODEX,
];

it("из нескольких Sonnet берётся новейший: версии сравниваются числами, дата в имени версией не считается", async () => {
  expect(await modelTaken(catalog("claude-opus-5-6", "claude-sonnet-4-5-20250929", "claude-sonnet-4-6", "claude-sonnet-5", "claude-sonnet-5-5", "claude-sonnet-5-6", "sonnet")))
    .toEqual({ providerId: "claude-code", modelId: "claude-sonnet-5-6" });
  expect(await modelTaken(catalog("claude-sonnet-5-10", "claude-sonnet-5-9"))).toEqual({ providerId: "claude-code", modelId: "claude-sonnet-5-10" });
});

it("версий Sonnet в каталоге нет, есть только псевдоним — берётся он", async () => {
  expect(await modelTaken(catalog("claude-opus-5-6", "opus", "sonnet"))).toEqual({ providerId: "claude-code", modelId: "sonnet" });
});

it("моделей Claude Code нет или список не прочитан — агент не создаётся", async () => {
  await expect(modelTaken([ACP_CODEX])).rejects.toMatchObject({ failure: { kind: "noModel" } });
  await expect(modelTaken(null)).rejects.toMatchObject({ failure: { kind: "noModel" } });
});

const agent = (profileId: string, model: { providerId: string; modelId: string } | null, draftOnTop = false): AgentView => ({
  profileId, profileRev: 1, name: profileId, slug: profileId, department: "mechanicus", kind: "agent", archived: false,
  publishedRevId: `rev-${profileId}`, current: model && { roleId: "r1", model, tools: [] },
  revisions: [...(draftOnTop ? [{ id: `draft-${profileId}`, revNo: 2, state: "draft" }] : []), { id: `rev-${profileId}`, revNo: 1, state: "published" }],
} as AgentView);
const none: OwnExecutor = {};

it("без явного выбора берётся опубликованный агент с моделью Claude Code, а не первый по списку", () => {
  expect(executorOf([agent("gpt", ACP_CODEX), agent("sonnet", SONNET)], null, none)?.profileId).toBe("sonnet");
});

it("годного опубликованного нет — будет создан свой", () => {
  expect(executorOf([agent("gpt", ACP_CODEX)], null, none)).toBeUndefined();
});

it("неизвестную модель можно выбрать только вручную", () => {
  expect(executorOf([agent("old", null)], "old", none)?.profileId).toBe("old");
  expect(executorOf([agent("edited", ACP_CODEX, true)], "edited", none)?.profileId).toBe("edited");
});

it("выбранный владельцем агент не подменяется", () => {
  expect(executorOf([agent("gpt", ACP_CODEX), agent("sonnet", SONNET)], "gpt", none)?.profileId).toBe("gpt");
});

it("без выбора черновик не доказывает модель публикации, даже когда в нём Sonnet", () => {
  const unknown = [agent("draft", SONNET, true), agent("old", null)];
  expect(executorOf([...unknown, agent("known", OPUS)], null, none)?.profileId).toBe("known");
  expect(executorOf(unknown, null, none)).toBeUndefined();
  expect(executorOf([agent("draft", SONNET, true)], null, none)).toBeUndefined();
  expect(executorOf([agent("old", null)], null, none)).toBeUndefined();
});

it("Sonnet с длинным контекстом участвует в сравнении, при равенстве берётся обычный", async () => {
  expect(await modelTaken(catalog("claude-sonnet-5-5", "claude-sonnet-5-6[1m]"))).toEqual({ providerId: "claude-code", modelId: "claude-sonnet-5-6[1m]" });
  expect(await modelTaken(catalog("claude-sonnet-5-6[1m]", "claude-sonnet-5-6"))).toEqual(SONNET);
  expect(await modelTaken(catalog("claude-opus-5", "sonnet[1m]"))).toEqual({ providerId: "claude-code", modelId: "sonnet[1m]" });
  expect(await modelTaken(catalog("sonnet[1m]", "sonnet"))).toEqual({ providerId: "claude-code", modelId: "sonnet" });
});

it("созданный этим окном агент не выбирается по старой памяти, если поверх публикации появился черновик", () => {
  const own = { agent: { id: "my", body: { name: "Исполнитель", roleId: "r1", model: SONNET, tools: ["result.report"] } } };
  expect(executorOf([agent("my", SONNET, true)], null, own)).toBeUndefined();
  expect(executorOf([agent("my", ACP_CODEX)], null, own)).toBeUndefined();
  expect(executorOf([{ ...agent("my", SONNET), publishedRevId: null }], null, own)?.profileId).toBe("my");
});

it("быстрый запуск создаёт исполнителя только из разрешённых поставщиков", async () => {
  expect(await modelTaken([SONNET, { providerId: "codex", modelId: "c1" }], ["codex"]))
    .toEqual({ providerId: "codex", modelId: "c1" });
  await expect(modelTaken([SONNET], [])).rejects.toMatchObject({ failure: { kind: "noModel" } });
});

it("автоматический выбор пропускает агента отключённого поставщика", () => {
  const roster = [agent("claude", SONNET), agent("codex", { providerId: "codex", modelId: "c1" })];
  expect(executorOf(roster, null, {}, ["codex"])?.profileId).toBe("codex");
});
