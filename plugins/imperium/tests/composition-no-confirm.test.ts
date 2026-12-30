// T1547 (D1181): «поставил — работает». Настройки по умолчанию, ни одной подписи: от новой базы до принятой задачи, на
// настоящих слоях прав; то же на базе с уже настроенным ключом владельца. Инструменты исполнителя — в прежних пределах.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { installed, prepared, taskRow, ok } from "./support/installed-world.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

describe.each([["новая база", false], ["база с ключом владельца", true]])("без подтверждения: %s", (_name, withKey) => {
  it("пуск и приёмка без единой подписи; узел допущен и удержание снято само; исполнитель чужую задачу не трогает", async () => {
    const world = await installed(withKey);
    const { h, command, node } = world;
    await vi.waitFor(() => expect(sql(h).all("SELECT node_id, admission FROM cluster_node")).toEqual([{ node_id: node, admission: "admitted" }]));
    const { project, campaign, tasks: [mine, other] } = await prepared(world);
    const scope = { project, campaign, task: mine };
    const send = async (name: string, payload: object = {}) => ok(await command(name, { scope, payload, expected_rev: taskRow(h, mine).rev }));
    /** Отпечаток показанного окно берёт из `view.task` (T1566). */
    const shown = async () => ({ shown_mark: (await h.callRpc("view.task", { taskId: mine })).value.task.shownMark });

    await send("attempt.start");
    await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM execution_attempt WHERE thread_id IS NOT NULL")).toHaveLength(1));
    const threadId = sql(h).get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!.thread_id;
    const tool = async (name: string, args: unknown) => JSON.parse((await h.callTool(name, args, { threadId })).content[0].text);

    // Исполнитель чужую задачу не трогает: ни отчётом, ни переходом.
    const before = taskRow(h, other);
    expect(await tool("imperium_result_report", { scope: { task: other }, payload: { result: "pass" } })).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(await tool("imperium_task_transition", { scope: { task: other }, payload: { to: "review" } })).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect([taskRow(h, other), sql(h).all("SELECT 1 FROM evidence WHERE task_id = ?", [other])]).toEqual([before, []]);

    expect(await tool("imperium_result_report", { scope: { task: mine }, payload: { result: "pass" } })).toMatchObject({ status: "ok" });
    expect(await tool("imperium_task_transition", { scope: { task: mine }, payload: { to: "review" } })).toMatchObject({ status: "ok" });
    await send("check.run");
    await send("review.verify", { result: "pass" });
    await send("task.accept", await shown());

    expect(taskRow(h, mine).phase).toBe("accepted");
    expect(sql(h).all("SELECT 1 FROM approval")).toEqual([]);
    // Подтверждение без подписи гарантированным не называется.
    expect(sql(h).get<{ permission_json: string }>("SELECT permission_json FROM event WHERE action = 'task.accept'")!.permission_json).toContain("\"independence\":\"advisory\"");
  });

  it("контекст панели говорит, что спрашивать не нужно; присланная подпись не проверяется", async () => {
    const { h, command } = await installed(withKey);
    expect(await h.callRpc("owner.session.context", {})).toMatchObject({ confirm: "none" });
    expect(await command("role.create", { payload: { name: "Инженер", department: "mechanicus", permissions: ["task.view"] }, owner_proof: { signature: "не подпись" } }))
      .toMatchObject({ status: "ok" });
  });
});
