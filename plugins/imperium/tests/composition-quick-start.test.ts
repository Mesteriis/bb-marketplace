// T1550: то, на что опирается «Новая задача → Запустить», — на настоящем корне: задача без единого критерия пускается, а
// длинный многострочный текст владельца доходит до исполнителя целиком.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "./support/root-world.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";

afterAll(() => disposeStorageHosts());
afterEach(unloadWorlds);

const TEXT = `Выгрузить отчёт за квартал\n${"Строка с подробностями задания.\n".repeat(190)}Последняя строка.`;

/** Новая задача теми же командами, что шлёт окно: создать, в анализ, в «Готово к работе», назначить. */
async function assigned(t: World, title: string): Promise<{ task: string; rev: () => number }> {
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const task = owner("task.create", { title, project_id: "p1" }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
  const rev = () => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
  const step = (name: string, payload: unknown) => expect(owner(name, payload, { scope: { task }, expected_rev: rev() })).toMatchObject({ status: "ok" });
  step("task.transition", { to: "analysis" });
  step("task.transition", { to: "ready" });
  step("task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" });
  expect(t.port.all("SELECT 1 FROM criterion WHERE task_id = ?", [task])).toEqual([]);
  return { task, rev };
}

describe("задача без критерия и длинный текст (T1550)", () => {
  it("пуск принят, исполнитель получает весь текст; название треда BB — первая строка (D1188)", async () => {
    const t = await booted();
    const { task, rev } = await assigned(t, TEXT);
    const launch = t.envelope("attempt.start", {}, { scope: { task }, expected_rev: rev() });
    expect(await launchPrepare.execute(launch, t.signed(launch))).toMatchObject({ status: "ok" });
    const spawns = () => t.h.fake.calls.filter((call) => call.method === "threads.spawn");
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(spawns()).toHaveLength(1);
    });
    const [{ args }] = spawns() as unknown as [{ args: { prompt: string; title: string } }];
    expect(args.prompt).toContain(`# Поручение: ${TEXT}`);
    expect(args.title).toBe("🦅 Выгрузить отчёт за квартал");
  });

  it("за пределом длины поручения у профиля — отказ пуска с числами, тред не создан", async () => {
    const t = await booted();
    // Предел проверяется до пуска: профиль теста — 20 000 знаков.
    const { task, rev } = await assigned(t, "x".repeat(20_000));
    const launch = t.envelope("attempt.start", {}, { scope: { task }, expected_rev: rev() });
    expect(await launchPrepare.execute(launch, t.signed(launch))).toMatchObject({
      status: "rejected", error: { code: "brief_too_large", params: { limit: 20_000 } },
    });
    expect(t.port.all("SELECT 1 FROM execution_attempt WHERE task_id = ?", [task])).toEqual([]);
  });
});
