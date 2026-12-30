// T1519, D914: команда, которая не уходила (отмена фразы, состояние ушло вперёд), исхода не имеет.
import { describe, expect, it } from "vitest";
import type { Result } from "../../core/application/result.ts";
import { NotSent } from "../not-sent.ts";
import type { BoardActionsPort, BoardCommand, BoardTask } from "../ports.ts";
import { commandsOf, CREATE, type Request } from "./board-commands.ts";

const ROW = { taskId: "t1", rev: 4, phase: "ready" } as BoardTask;
const ASSIGN: Request = {
  key: "t1", row: ROW, link: null, reconnects: 0,
  command: { name: "task.assign", scope: { task: "t1" }, expectedRev: 4, payload: { profile_revision_id: "r1" } },
};
const CREATION: Request = {
  key: CREATE, row: null, link: null, reconnects: 0,
  command: { name: "task.create", scope: { project: "p1", campaign: "c1" }, payload: { title: "Разбор", project_id: "p1" } },
};

function stand(...replies: (Error | Result["status"])[]) {
  const sent: BoardCommand[] = [];
  const port = {
    submit: async (command: BoardCommand) => {
      sent.push(command);
      const next = replies.shift()!;
      if (next instanceof Error) throw next;
      return { status: next, entity_refs: [], event_id: "e" } as Result;
    },
  } as unknown as BoardActionsPort;
  return { commands: commandsOf(port), sent };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("не отправлено", () => {
  it.each([["задачи", ASSIGN], ["создания", CREATION]])("команда %s: ни наложения, ни сообщения; повтор идёт с тем же id", async (_name, request) => {
    const t = stand(new NotSent("cancelled"), "ok");
    t.commands.send(request);
    await settle();
    const { moves, problems, last, conflicts } = t.commands.state();
    expect([moves.size, problems.size, last, conflicts]).toEqual([0, 0, null, 0]);
    t.commands.send(request);
    expect(t.sent[1]!.commandId).toBe(t.sent[0]!.commandId);
  });

  it("потерянный ранее ответ остаётся сказанным: повтор с отменённой фразой его не стирает", async () => {
    const t = stand(new Error("offline"), new NotSent("cancelled"));
    t.commands.send(ASSIGN);
    await settle();
    const before = t.commands.state().moves.get("t1");
    t.commands.send(ASSIGN);
    await settle();
    const { moves, problems } = t.commands.state();
    expect([moves.get("t1"), problems.get("t1")?.verdict]).toEqual([before, "unconfirmed"]);
  });

  it("обычное отклонение — по-прежнему «не подтверждено»", async () => {
    const t = stand(new Error("offline"));
    t.commands.send(ASSIGN);
    await settle();
    expect(t.commands.state().moves.get("t1")?.verdict).toBe("unconfirmed");
  });
});
