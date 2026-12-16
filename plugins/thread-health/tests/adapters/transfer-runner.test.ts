import { describe, expect, it } from "vitest";
import { createTransferRunner } from "../../src/adapters/bb/transfer-runner.ts";
import type { TransferState, TransferStore } from "../../src/core/transfer-ports.ts";

const state = (step: TransferState["step"]): TransferState => ({
  threadId: "thr_old",
  step,
  route: "old-agent",
  newThreadId: null,
  handoffPath: null,
  digestPath: null,
  blockedBy: [],
  error: null,
  startedAt: 1,
  copyDeadlineAt: null,
});

function setup() {
  const saved: TransferState[] = [];
  const store: TransferStore = { load: async () => null, save: async (s) => void saved.push(s) };
  const invalidated: string[] = [];
  const logs: string[] = [];
  const runner = createTransferRunner({ store, onSaved: (id) => invalidated.push(id), log: (m) => logs.push(m) });
  return { runner, saved, invalidated, logs };
}

describe("dispose", () => {
  it("stops saving and invalidating, so a run in flight ends at its next save", async () => {
    const { runner, saved, invalidated, logs } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const result = runner.start("thr_old", async () => {
      await runner.store.save(state("asking-old"));
      await gate;
      await runner.store.save(state("spawning"));
      return state("spawning");
    });
    expect(await result).toMatchObject({ step: "asking-old" });
    runner.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved.map((s) => s.step)).toEqual(["asking-old"]);
    expect(invalidated).toEqual(["thr_old"]);
    expect(logs).toEqual([]);
    expect(runner.isActive("thr_old")).toBe(false);
  });

  it("does not report a background failure after dispose", async () => {
    const { runner, logs } = setup();
    runner.dispose();
    runner.resume("thr_old", async () => {
      throw new Error("late");
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(logs).toEqual([]);
  });
});
