// T1519: один клиент на плагин — вызов идёт последнему переданному `useRpc()`.
import { describe, expect, it } from "vitest";
import { createSharedRpc } from "./shared-rpc.ts";

const client = (name: string) => ({ call: async (method: string, input?: unknown) => [name, method, input] });

describe("createSharedRpc", () => {
  it("без клиента — отклонение; дальше вызывается последний переданный", async () => {
    const shared = createSharedRpc();
    await expect(shared.rpc.call("view.board")).rejects.toThrow("no_client");
    shared.use(client("первый"));
    expect(await shared.rpc.call("view.board", {})).toEqual(["первый", "view.board", {}]);
    shared.use(client("второй"));
    expect(await shared.rpc.call("view.task", { taskId: "t" })).toEqual(["второй", "view.task", { taskId: "t" }]);
  });
});
