// P3D-01d: наблюдатель результата `effects.release`. Удержание снимается только после фиксации (`ok`) и только если тело
// команды несёт идентификатор этого запуска: повтор старой команды отдаёт сохранённый `ok` с чужим `boot_id`.
import { describe, expect, it } from "vitest";
import type { Result } from "../../core/application/result.ts";
import { effectsReleaseReceiver } from "./effects-release.ts";

const result = (status: Result["status"]): Result => ({ status, entity_refs: [], event_id: null }) as Result;
const released = (status: Result["status"], command: unknown, bootId = "b2"): number => {
  let calls = 0;
  effectsReleaseReceiver.observe(result(status), () => void (calls += 1), { command, bootId });
  return calls;
};
const command = (bootId: string) => ({ name: "effects.release", payload: { boot_id: bootId, pending_hash: "0".repeat(64) } });

describe("effectsReleaseReceiver", () => {
  it("слушает только effects.release", () => {
    expect(effectsReleaseReceiver.operation).toBe("effects.release");
  });

  it("ok и boot_id этого запуска — снимает один раз", () => {
    expect(released("ok", command("b2"))).toBe(1);
  });

  it("сохранённый ok старой команды (чужой boot_id) — не снимает", () => {
    expect(released("ok", command("b1"))).toBe(0);
  });

  it.each(["rejected", "unknown", "conflict", "accepted_pending"] as const)("результат %s — не снимает", (status) => {
    expect(released(status, command("b2"))).toBe(0);
  });

  it.each([[null], [undefined], ["effects.release"], [{}], [{ payload: null }], [{ payload: "b2" }], [{ boot_id: "b2" }]])("тело без boot_id (%j) — не снимает и не бросает", (raw) => {
    expect(released("ok", raw)).toBe(0);
  });
});
