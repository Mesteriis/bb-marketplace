// P4-15 (D914): учёт команд экрана над компонентами — одна команда на место и один command_id, пока сервер не решил.
import { describe, expect, it } from "vitest";
import type { RosterAnswer, RosterPort } from "../ports.ts";
import { rosterCommandsOf } from "./roster-commands.ts";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("учёт команд ролей и агентов", () => {
  it("пока команда в пути, вторая на то же место не уходит; на другое — уходит; сказанное не забывается", async () => {
    const commands = rosterCommandsOf({} as RosterPort);
    const sent: string[] = [];
    const run = (body: string) => {
      sent.push(body);
      return new Promise<RosterAnswer>(() => {});
    };
    commands.send("role", "a", run);
    commands.send("role", "b", run);
    commands.send("agent", "c", run);
    commands.forget("role");
    await settle();
    expect(sent).toEqual(["a", "c"]);
    expect(commands.state().outcomes.get("role")).toEqual({ kind: "sending", body: "a" });
  });
  it.each([[undefined], [null], [{}], [{ ok: false }]])("ответ не по форме %j — «не подтверждён», id остаётся", async (reply) => {
    const commands = rosterCommandsOf({} as RosterPort);
    const ids: string[] = [];
    const run = async (_body: string, id: string) => {
      ids.push(id);
      return reply as unknown as RosterAnswer;
    };
    commands.send("role", "a", run);
    await settle();
    commands.send("role", "a", run);
    await settle();
    expect(commands.state().outcomes.get("role")?.kind).toBe("unconfirmed");
    expect(ids[1]).toBe(ids[0]);
  });
});
