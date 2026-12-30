// T1556 (D1220): окно системы одно на запуск. Проверка присутствия здесь подставная.
import { describe, expect, it } from "vitest";
import type { OwnerPresence, PresenceAnswer } from "./owner-presence.ts";
import { presenceWindow } from "./presence-window.ts";

function world() {
  const opened: { reason: string; signal: AbortSignal; answer: (value: PresenceAnswer) => void }[] = [];
  const presence: OwnerPresence = {
    available: async () => ({ available: true }),
    confirm: (reason, signal) => new Promise((answer) => void opened.push({ reason, signal: signal!, answer })),
  };
  return { opened, window: presenceWindow(presence) };
}

describe("одно окно системы", () => {
  it("другой ключ узнаёт, о чём уже спрашивают; тот же ждёт общий ответ; после ответа окно свободно", async () => {
    const { opened, window } = world();
    const first = window.ask("a", "принять «А»");
    const same = window.ask("a", "принять «А»");
    expect(await window.ask("b", "принять «Б»")).toEqual({ asking: "принять «А»" });
    opened[0]!.answer("confirmed");
    expect([await first, await same, opened.length]).toEqual(["confirmed", "confirmed", 1]);
    const next = window.ask("b", "принять «Б»");
    opened[1]!.answer("declined");
    expect(await next).toBe("declined");
  });

  it("окно закрывают, только когда ушли все ждущие; ушедший «да» не получает", async () => {
    const { opened, window } = world();
    const [one, two] = [new AbortController(), new AbortController()];
    const first = window.ask("a", "р", one.signal);
    const second = window.ask("a", "р", two.signal);
    one.abort();
    expect(opened[0]!.signal.aborted).toBe(false);
    opened[0]!.answer("confirmed");
    expect([await first, await second]).toEqual(["failed", "confirmed"]);
    const [three, four] = [new AbortController(), new AbortController()];
    const both = [window.ask("c", "р", three.signal), window.ask("c", "р", four.signal)];
    three.abort();
    four.abort();
    expect(opened[1]!.signal.aborted).toBe(true);
    opened[1]!.answer("failed");
    expect(await Promise.all(both)).toEqual(["failed", "failed"]);
    expect(await window.ask("d", "р", AbortSignal.abort())).toBe("failed");
    expect(opened).toHaveLength(2);
  });
});
