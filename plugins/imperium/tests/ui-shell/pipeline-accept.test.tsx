// @vitest-environment jsdom
// Принятие итога из окна (T1575): настоящие app.tsx, корень, команды и git во временном проекте. Подтверждение владельца —
// как у приёмки задачи; программа присутствия подставная: системное окно macOS здесь не вызывается.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import entry from "../../host.ts";
import type { PresenceAnswer } from "../../src/adapters/bb/owner-presence.ts";
import { OWNER_KDF } from "../../src/core/application/assurance/crypto-port.ts";
import { pipelineRunsPort } from "../../src/core/orchestration/pipeline/run-port.ts";
import { patchRun, saveVersion, setRunState } from "../../src/core/orchestration/pipeline/store.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { nodeOwnerCrypto } from "../support/node-owner-crypto.ts";
import { createSandbox, type Sandbox } from "../support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "../support/root-world.ts";
import { click, mount, testid, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useBbNavigate: () => ({ toThread: vi.fn() }),
  experimental_useSidebarThreads: () => ({ threads: [] }),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

const PHRASE = "кот семь";
const TITLE = "Список дел";
const AGENT = {
  key: "need", title: "Требования", kind: "agent" as const, roles: [{ role: "imperium-developer", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-5" } }],
  permissionMode: "full" as const, parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [AGENT, { key: "own", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };

let s: Sandbox;
afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
  s?.close();
  vi.unstubAllEnvs();
});

async function world(mode: "none" | "phrase" | "touchid") {
  s = createSandbox();
  const repo = await s.repo("web");
  s.write(join(repo, "README.txt"), "проект\n");
  const base = await s.commit(repo, "начало");
  const data = s.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", s.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
  const touch = { asked: [] as string[], answer: null as ((answer: PresenceAnswer) => void) | null };
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const keys = { crypto: nodeOwnerCrypto, phrase: PHRASE, kdf: { salt: "00112233445566778899aabbccddeeff", ...OWNER_KDF } };
  const t = await booted(keys, undefined, undefined, {
    hosts: { experimental_client: () => ({ call: (method: string, input: unknown) => harness.experimental_call(method as never, input as never) }) },
    projects: { list: async () => listed, get: async () => listed[0], branches: async () => ({ defaultBranch: "main" }) },
    parts: {
      presence: {
        available: async () => ({ available: true }),
        confirm: (reason: string) => (touch.asked.push(reason), new Promise<PresenceAnswer>((resolve) => void (touch.answer = resolve))),
      },
    },
  });
  seed(t);
  if (mode !== "none") t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner.confirm_mode', ?, 1, 1, 'seed')", [mode]);
  expect(t.storage().uow.run((tx) => saveVersion(tx, { id: "short", name: "Короткий", definition: DEFINITION, base_version: 0 }, { actor: "owner", now: 1 })))
    .toMatchObject({ ok: true, value: { ok: true } });
  host.rpc = {
    call: async (method, input) => t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), {
      experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal,
    }),
  };
  const body = t.envelope("pipeline.run.create", { pipeline_id: "short", title: TITLE, text: "Сделать список дел", start: false }, { scope: { project: "p1" } });
  const { command_id, scope, payload, correlation_id } = body;
  const made = await host.rpc.call("pipeline.run.create", { command_id, scope, payload, correlation_id }) as { entity_refs: { id: string }[] };
  const id = made.entity_refs[0]!.id;
  const copy = s.path("work");
  await s.git(repo, "worktree", "add", "-q", "-b", `imperium/${id}`, copy, base);
  s.write(join(copy, "result.md"), "итог заявки\n");
  await s.git(copy, "add", "-A");
  await s.git(copy, "commit", "-q", "-m", "работа");
  const work = await s.git(copy, "rev-parse", "HEAD");
  await s.git(repo, "worktree", "remove", copy);
  expect(t.storage().uow.run((tx) => {
    const by = { actor: "k6", now: 2 };
    pipelineRunsPort.start(tx, id, by, null);
    patchRun(tx, id, { wait_reason: "result_ready", wait_params: {}, wait_since: 2, result_head: work }, by);
    setRunState(tx, id, "waiting_owner", by);
  })).toMatchObject({ ok: true });
  const run = () => t.port.get<{ state: string; result: string | null }>("SELECT state, result FROM pipeline_run")!;
  const head = () => s.git(repo, "rev-parse", "main");
  return { t, repo, base, run, head, touch, sandbox: s };
}

const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".ip button"))
  .find((b) => b.textContent?.trim() === label && !b.disabled && !b.closest("[hidden]"));
const alerts = () => Array.from(document.querySelectorAll(".ip [role=alert]")).map((a) => a.textContent).join(" ");
const dialog = () => document.querySelector<HTMLElement>('[data-part="accept-window"]');

/** Открытая в окне заявка, ждущая решения по итогу. */
async function open() {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let panel: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof panel) => { panel = given; } } });
  const { component: Body, headerContent: Header } = panel!;
  mount(<Header />);
  mount(<Body />);
  await until(() => expect(document.querySelector(".if-banner")?.textContent, alerts()).toContain(TITLE));
  await click(button("Открыть итог"));
  await until(() => expect(button("Принять и влить"), alerts()).toBeDefined());
}

async function say(phrase: string) {
  await until(() => expect(testid("owner-phrase")).not.toBeNull());
  testid("owner-phrase")!.querySelector("input")!.value = phrase;
  await click(testid("owner-phrase")!.querySelector<HTMLButtonElement>('button[type="submit"]'));
}

describe("режим фразы", () => {
  it.each([
    ["Принять и влить", "Принять и влить итог?", "merged"],
    ["Принять, ветку оставить", "Принять итог, ветку оставить?", "branch_kept"],
  ])("«%s»: окно называет заявку, фраза принимает", async (label, question, result) => {
    const w = await world("phrase");
    await open();
    await click(button(label));
    await until(() => expect(testid("owner-phrase")).not.toBeNull());
    expect(dialog()!.querySelector("h4")?.textContent).toBe(question);
    expect(dialog()!.querySelector("bdi")?.textContent).toBe(TITLE);
    await say(PHRASE);
    await until(() => expect(w.run(), alerts()).toMatchObject({ state: "done", result }));
    expect((await w.head()) === w.base).toBe(result === "branch_kept");
  }, 45_000);

  it("окно закрыто без фразы — заявка ждёт, слияния нет", async () => {
    const w = await world("phrase");
    await open();
    await click(button("Принять и влить"));
    await until(() => expect(testid("owner-phrase")).not.toBeNull());
    await click(dialog()!.querySelector<HTMLButtonElement>("[data-part=cancel]"));
    await until(() => expect(button("Принять и влить")).toBeDefined());
    expect([w.run().state, await w.head()]).toEqual(["waiting_owner", w.base]);
  }, 45_000);
});

it("режим отпечатка: окно ждёт Mac и называет заявку, согласие принимает", async () => {
  const w = await world("touchid");
  await open();
  await click(button("Принять и влить"));
  await until(() => expect(dialog()?.querySelector("bdi")?.textContent).toBe(TITLE));
  await until(() => expect(w.touch.answer).not.toBeNull());
  expect(w.touch.asked).toEqual([`Империум: принять итог «${TITLE}» и влить`]);
  await act(async () => w.touch.answer!("confirmed"));
  await until(() => expect(w.run(), alerts()).toMatchObject({ state: "done", result: "merged" }));
}, 45_000);

it("отказ слияния: окно называет файлы, после уборки та же кнопка вливает", async () => {
  const w = await world("none");
  await open();
  w.sandbox.write(join(w.repo, "README.txt"), "правка владельца\n");
  await click(button("Принять и влить"));
  await until(() => expect(alerts()).toContain("README.txt"));
  expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
  await w.sandbox.git(w.repo, "checkout", "--", "README.txt");
  await until(() => expect(button("Принять и влить")).toBeDefined());
  await click(button("Принять и влить"));
  await until(() => expect(w.run(), alerts()).toMatchObject({ state: "done", result: "merged" }));
}, 45_000);
