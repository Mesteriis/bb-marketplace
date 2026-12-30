// T1552: возврат на доработку с замечанием на настоящем корне — замечание доходит до поручения новой попытки.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "./support/root-world.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";

afterAll(() => disposeStorageHosts());
afterEach(unloadWorlds);

const NOTE = "Добавьте проверку пустого списка";

function ownerOf(t: World) {
  return (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
}

async function launch(t: World): Promise<void> {
  const body = t.envelope("attempt.start", {}, { scope: { task: "t1" }, expected_rev: t.rev() });
  expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
}

const prompts = (t: World): string[] =>
  t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => (call.args as { prompt: string }).prompt);

/** Пуск, отчёт и сдача на проверку настоящими командами; тред исполнителя закончил ход. */
async function submitted(t: World): Promise<void> {
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const owner = ownerOf(t);
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const criterion = { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } };
  expect(owner("criteria.modify", criterion, { expected_rev: t.rev() })).toMatchObject({ status: "ok" });
  await launch(t);
  await t.imperium.tick();
  await t.imperium.tick();
  const { thread_id: threadId } = t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!;
  const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task: "t1" } }), t.tool(threadId));
  expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
  expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  await t.h.settle(threadId);
  await t.imperium.tick();
  // Конец хода попытку не закрывает: она всё ещё «работает», пока результат не примут или не вернут.
  expect(t.port.all("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "running" }]);
}

/** Возврат остановил прежний тред: пуск открывается после подтверждения хоста (T1552-r1). */
async function previousStopped(t: World): Promise<void> {
  const first = () => t.port.get<{ thread_id: string; execution_state: string }>("SELECT thread_id, execution_state FROM execution_attempt ORDER BY attempt_no LIMIT 1")!;
  await t.imperium.tick();
  // Новый конец хода: у остановленного треда своя отметка времени, прежнее событие повтором не считается.
  t.h.fake.clock.advance(1000);
  t.h.fake.controls.confirmStop(first().thread_id);
  await t.h.settle(first().thread_id);
  await vi.waitFor(async () => {
    await t.imperium.tick();
    expect(first().execution_state).toBe("stopped");
  });
}

describe("возврат на доработку с замечанием (T1552)", () => {
  it("замечание владельца входит в поручение новой попытки, в первом поручении его нет", async () => {
    const t = await booted();
    await submitted(t);
    expect(ownerOf(t)("review.reject", { comment: NOTE }, { scope: { task: "t1" }, expected_rev: t.rev() })).toMatchObject({ status: "ok" });
    expect(t.phase()).toBe("work");
    await previousStopped(t);
    await launch(t);
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(prompts(t)).toHaveLength(2);
    });
    const [first, second] = prompts(t);
    expect(first).not.toContain(NOTE);
    expect(second).toContain(`## Замечание владельца к прошлой попытке\n${NOTE}`);
  });

  it("без замечания раздела в поручении нет", async () => {
    const t = await booted();
    await submitted(t);
    expect(ownerOf(t)("review.reject", {}, { scope: { task: "t1" }, expected_rev: t.rev() })).toMatchObject({ status: "ok" });
    await previousStopped(t);
    await launch(t);
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(prompts(t)).toHaveLength(2);
    });
    expect(prompts(t)[1]).not.toContain("Замечание владельца");
  });
});
