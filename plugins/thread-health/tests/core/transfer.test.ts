import { describe, expect, it } from "vitest";
import {
  advanceTransfer,
  archiveMoved,
  COPY_TIMEOUT_MS,
  OLD_AGENT_TIMEOUT_MS,
  STOP_SETTLE_TIMEOUT_MS,
  startTransfer,
} from "../../src/core/transfer.ts";
import type { TransferState } from "../../src/core/transfer-ports.ts";
import type { Diagnosis, Severity, SignId } from "../../src/core/types.ts";
import { createFakes, type Fakes } from "./fakes.ts";

function diagnosis(signs: [SignId, Severity][]): Diagnosis {
  return {
    status: "overloaded",
    showBanner: true,
    signs: signs.map(([id, severity]) => ({ id, severity, value: 1, warnAt: 1, criticalAt: 2, text: "x" })),
  };
}

const heavy = diagnosis([["heavy-history", "critical"]]);
const twoWarns = diagnosis([
  ["context-limit", "warn"],
  ["slow-start", "warn"],
]);

const MANIFEST = "/s/new/handoff-copied.json";
const EXISTS_MANIFEST = `exists:h-new:${MANIFEST}`;
const VERIFY = `verifyCopies:h-new:${MANIFEST}:/s/old:/s/new`;
const DIGEST = "/s/old/thread-health/digest.md";

function waitingState(overrides: Partial<TransferState> = {}): TransferState {
  return {
    threadId: "old",
    step: "waiting-copy",
    route: "old-agent",
    newThreadId: "new",
    handoffPath: "/s/old/handoff-1000.md",
    digestPath: null,
    blockedBy: [],
    error: null,
    startedAt: 1000,
    copyDeadlineAt: 1000 + COPY_TIMEOUT_MS,
    ...overrides,
  };
}

function seed(fakes: Fakes, state: TransferState): void {
  fakes.store.set(state.threadId, state);
}

function stored(fakes: Fakes): TransferState | undefined {
  return fakes.store.get("old");
}

describe("startTransfer", () => {
  it("goes straight to a new agent when the history is heavy", async () => {
    const fakes = createFakes();
    const state = await startTransfer("old", heavy, fakes.ports);
    expect(state).toEqual({
      threadId: "old",
      step: "waiting-copy",
      route: "new-agent",
      newThreadId: "new",
      handoffPath: null,
      digestPath: DIGEST,
      blockedBy: [],
      error: null,
      startedAt: 1000,
      copyDeadlineAt: 1000 + 1_800_000,
    });
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual(["get:old", "digestEntries:old", `write:h-old:${DIGEST}`, "spawn"]);
    expect(fakes.written.has(DIGEST)).toBe(true);
    expect(fakes.spawned[0]?.prompt).toContain(DIGEST);
  });

  it("asks the old agent first when signs are not critical", async () => {
    const fakes = createFakes();
    fakes.files.add("/s/old/handoff-1000.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual(waitingState());
    expect(fakes.calls).toEqual([
      "get:old",
      "sendPrompt:old",
      "waitIdle:old:300000",
      "exists:h-old:/s/old/handoff-1000.md",
      "spawn",
    ]);
    expect(OLD_AGENT_TIMEOUT_MS).toBe(300_000);
    expect(fakes.prompts[0]).toContain("/s/old/handoff-1000.md");
    expect(fakes.spawned[0]?.prompt).toContain("/s/old/handoff-1000.md");
    expect(fakes.written.size).toBe(0);
  });

  it("falls back when the old agent times out", async () => {
    const fakes = createFakes({}, { waitIdle: "timeout" });
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual(
      waitingState({ route: "new-agent", handoffPath: null, digestPath: DIGEST }),
    );
    expect(fakes.calls).toEqual([
      "get:old",
      "sendPrompt:old",
      "waitIdle:old:300000",
      "stop:old",
      "waitIdle:old:30000",
      "digestEntries:old",
      `write:h-old:${DIGEST}`,
      "spawn",
    ]);
  });

  it("falls back when the old agent's turn fails", async () => {
    const fakes = createFakes({}, { waitIdle: "failed" });
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual(
      waitingState({ route: "new-agent", handoffPath: null, digestPath: DIGEST }),
    );
    expect(fakes.calls).toEqual([
      "get:old",
      "sendPrompt:old",
      "waitIdle:old:300000",
      "digestEntries:old",
      `write:h-old:${DIGEST}`,
      "spawn",
    ]);
  });

  it("does not accept a handoff after a failed turn even when the file exists", async () => {
    const fakes = createFakes({}, { waitIdle: "failed" });
    fakes.files.add("/s/old/handoff-1000.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.route).toBe("new-agent");
    expect(state.handoffPath).toBeNull();
    expect(state.digestPath).toBe(DIGEST);
    expect(fakes.written.has(DIGEST)).toBe(true);
    expect(fakes.spawned[0]?.prompt).not.toContain("/s/old/handoff-1000.md");
  });

  it("does not accept a handoff after a timeout even when the file exists", async () => {
    const fakes = createFakes({}, { waitIdle: "timeout" });
    fakes.files.add("/s/old/handoff-1000.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.route).toBe("new-agent");
    expect(state.handoffPath).toBeNull();
    expect(fakes.spawned[0]?.prompt).not.toContain("/s/old/handoff-1000.md");
  });

  it("ignores an old handoff.md from earlier work", async () => {
    const fakes = createFakes();
    fakes.files.add("/s/old/handoff.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.route).toBe("new-agent");
    expect(state.handoffPath).toBeNull();
    expect(fakes.calls).toContain("exists:h-old:/s/old/handoff-1000.md");
    expect(fakes.calls).not.toContain("exists:h-old:/s/old/handoff.md");
  });

  it("names the handoff after the start of this transfer", async () => {
    const fakes = createFakes();
    fakes.clock.now = 4242;
    fakes.files.add("/s/old/handoff-4242.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.route).toBe("old-agent");
    expect(state.handoffPath).toBe("/s/old/handoff-4242.md");
    expect(fakes.prompts[0]).toContain("/s/old/handoff-4242.md");
    expect(fakes.spawned[0]?.prompt).toContain("/s/old/handoff-4242.md");
  });

  it("ends failed and spawns nothing when the old agent does not stop", async () => {
    const fakes = createFakes({}, { waitIdle: "timeout", settle: "timeout" });
    fakes.files.add("/s/old/handoff-1000.md");
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual({
      threadId: "old",
      step: "failed",
      route: "old-agent",
      newThreadId: null,
      handoffPath: "/s/old/handoff-1000.md",
      digestPath: null,
      blockedBy: [],
      error: "Старый тред не остановился. Дождитесь остановки и повторите перенос.",
      startedAt: 1000,
      copyDeadlineAt: null,
    });
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual(["get:old", "sendPrompt:old", "waitIdle:old:300000", "stop:old", "waitIdle:old:30000"]);
  });

  it.each(["idle", "failed"] as const)("goes on to the new agent when the stopped thread settles as %s", async (settle) => {
    const fakes = createFakes({}, { waitIdle: "timeout", settle });
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.step).toBe("waiting-copy");
    expect(state.route).toBe("new-agent");
    expect(fakes.calls).toContain("spawn");
  });

  it("takes the new-agent route for a critical stream-drops sign alone", async () => {
    const fakes = createFakes();
    const state = await startTransfer(
      "old",
      diagnosis([
        ["heavy-history", "ok"],
        ["stream-drops", "critical"],
      ]),
      fakes.ports,
    );
    expect(state.route).toBe("new-agent");
    expect(fakes.calls).toEqual(["get:old", "digestEntries:old", `write:h-old:${DIGEST}`, "spawn"]);
  });

  it("treats a failing stop as a port failure", async () => {
    const fakes = createFakes({}, { waitIdle: "timeout", throwOn: { stop: "stop failed" } });
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual({
      threadId: "old",
      step: "failed",
      route: "old-agent",
      newThreadId: null,
      handoffPath: "/s/old/handoff-1000.md",
      digestPath: null,
      blockedBy: [],
      error: "stop failed",
      startedAt: 1000,
      copyDeadlineAt: null,
    });
    expect(fakes.calls).toEqual(["get:old", "sendPrompt:old", "waitIdle:old:300000", "stop:old"]);
    expect(STOP_SETTLE_TIMEOUT_MS).toBe(30_000);
  });

  it("refuses a busy thread without sending anything", async () => {
    const fakes = createFakes();
    fakes.threads.old = { ...fakes.threads.old!, busy: true };
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state.step).toBe("failed");
    expect(state.error).toBe("Тред выполняет ход. Остановите его и повторите.");
    expect(state.newThreadId).toBeNull();
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual(["get:old"]);
  });

  it("does not spawn twice when started again or resumed", async () => {
    const fakes = createFakes();
    fakes.files.add("/s/old/handoff-1000.md");
    const first = await startTransfer("old", twoWarns, fakes.ports);
    const again = await startTransfer("old", twoWarns, fakes.ports);
    expect(again).toEqual(first);
    expect(fakes.calls.filter((entry) => entry === "spawn")).toEqual(["spawn"]);
    expect(stored(fakes)?.newThreadId).toBe("new");

    const resumed = createFakes({ store: fakes.store, files: fakes.files });
    const state = await advanceTransfer("old", resumed.ports);
    expect(state).toEqual(first);
    expect(resumed.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST]);
  });

  it("keeps parent and section and never sets the old thread as lifecycle owner", async () => {
    const fakes = createFakes();
    fakes.files.add("/s/old/handoff-1000.md");
    await startTransfer("old", twoWarns, fakes.ports);
    expect(fakes.spawned).toEqual([
      {
        projectId: "p",
        environmentId: "e",
        providerId: "codex",
        model: "m",
        title: "t (продолжение)",
        parentThreadId: "par",
        sectionId: "sec",
        prompt: expect.any(String),
      },
    ]);
  });

  it("strips a trailing slash from every storage path", async () => {
    const heavyRun = createFakes();
    heavyRun.threads.old = { ...heavyRun.threads.old!, storageRoot: "/s/old/" };
    await startTransfer("old", heavy, heavyRun.ports);
    expect(heavyRun.calls).toContain(`write:h-old:${DIGEST}`);

    const fakes = createFakes();
    fakes.threads.old = { ...fakes.threads.old!, storageRoot: "/s/old/" };
    fakes.threads.new = { ...fakes.threads.new!, storageRoot: "/s/new/" };
    fakes.files.add("/s/old/handoff-1000.md");
    const started = await startTransfer("old", twoWarns, fakes.ports);
    expect(started.handoffPath).toBe("/s/old/handoff-1000.md");
    expect(fakes.calls).toContain("exists:h-old:/s/old/handoff-1000.md");
    fakes.files.add(MANIFEST);
    await advanceTransfer("old", fakes.ports);
    expect(fakes.calls).toContain(EXISTS_MANIFEST);
    expect(fakes.calls).toContain(VERIFY);
  });

  it("retry after a failure reuses the already spawned thread", async () => {
    const fakes = createFakes();
    seed(fakes, waitingState({ step: "failed", error: "boom", blockedBy: ["x"], copyDeadlineAt: 5 }));
    fakes.clock.now = 9000;
    const state = await startTransfer("old", twoWarns, fakes.ports);
    expect(state).toEqual(waitingState({ startedAt: 1000, copyDeadlineAt: 9000 + 1_800_000 }));
    expect(fakes.calls).toEqual([]);
  });

  it("starts over after a failure without a spawned thread", async () => {
    const fakes = createFakes();
    seed(fakes, waitingState({ step: "failed", error: "boom", newThreadId: null, route: "new-agent", handoffPath: null }));
    fakes.clock.now = 7000;
    const state = await startTransfer("old", heavy, fakes.ports);
    expect(state).toEqual({
      threadId: "old",
      step: "waiting-copy",
      route: "new-agent",
      newThreadId: "new",
      handoffPath: null,
      digestPath: DIGEST,
      blockedBy: [],
      error: null,
      startedAt: 7000,
      copyDeadlineAt: 7000 + 1_800_000,
    });
    expect(fakes.calls).toEqual(["get:old", "digestEntries:old", `write:h-old:${DIGEST}`, "spawn"]);
  });

  it("records a spawned thread id before anything else can throw", async () => {
    const fakes = createFakes();
    const original = fakes.ports.store.save;
    let saves = 0;
    fakes.ports.store.save = async (state) => {
      saves += 1;
      await original(state);
    };
    await startTransfer("old", heavy, fakes.ports);
    // asking is skipped on the heavy route: initial save, then the save right after spawn.
    expect(saves).toBe(2);
    expect(stored(fakes)?.newThreadId).toBe("new");
  });
});

describe("advanceTransfer", () => {
  it("throws when no transfer was started", async () => {
    const fakes = createFakes();
    await expect(advanceTransfer("old", fakes.ports)).rejects.toThrow("Перенос не начат");
  });

  it("returns terminal states without any action", async () => {
    for (const step of ["archived", "moved", "failed"] as const) {
      const fakes = createFakes();
      const state = waitingState({ step });
      seed(fakes, state);
      expect(await advanceTransfer("old", fakes.ports)).toEqual(state);
      expect(fakes.calls).toEqual([]);
    }
  });

  it("resumes a saved spawning step", async () => {
    const fakes = createFakes();
    seed(fakes, waitingState({ step: "spawning", newThreadId: null, copyDeadlineAt: null }));
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState());
    expect(fakes.calls).toEqual(["get:old", "spawn"]);
  });

  it("resumes a saved asking-old step without sending the prompt again", async () => {
    const fakes = createFakes();
    fakes.files.add("/s/old/handoff-1000.md");
    seed(fakes, waitingState({ step: "asking-old", newThreadId: null, copyDeadlineAt: null }));
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState());
    expect(fakes.calls).toEqual([
      "get:old",
      "waitIdle:old:300000",
      "exists:h-old:/s/old/handoff-1000.md",
      "spawn",
    ]);
  });

  it("falls back to the new agent when a resumed ask finds no handoff", async () => {
    const fakes = createFakes({}, { waitIdle: "timeout" });
    seed(fakes, waitingState({ step: "asking-old", newThreadId: null, copyDeadlineAt: null }));
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ route: "new-agent", handoffPath: null, digestPath: DIGEST }));
    expect(fakes.calls).toEqual([
      "get:old",
      "waitIdle:old:300000",
      "stop:old",
      "waitIdle:old:30000",
      "digestEntries:old",
      `write:h-old:${DIGEST}`,
      "spawn",
    ]);
  });

  it("waits while the manifest is missing and the deadline has not passed", async () => {
    const fakes = createFakes();
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState());
    expect(fakes.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST]);
  });

  it("marks moved after 30 minutes without a manifest", async () => {
    const fakes = createFakes();
    seed(fakes, waitingState());
    fakes.clock.now = 1000 + 1_800_001;
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(
      waitingState({ step: "moved", blockedBy: ["Новый тред не подтвердил копирование за 30 минут"] }),
    );
    expect(fakes.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST]);
  });

  it("keeps waiting when the new thread failed but the deadline has not passed", async () => {
    const fakes = createFakes();
    fakes.threads.new = { ...fakes.threads.new!, failed: true };
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState());
    expect(fakes.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST]);
  });

  it("blames the failure of the new thread when the deadline passes without a manifest", async () => {
    const fakes = createFakes();
    fakes.threads.new = { ...fakes.threads.new!, failed: true };
    seed(fakes, waitingState());
    fakes.clock.now = 1000 + 1_800_001;
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "moved", blockedBy: ["Новый тред завершился сбоем"] }));
    expect(fakes.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST]);
  });

  it("adds the failure of the new thread after the verification problems when the manifest exists", async () => {
    const fakes = createFakes(
      {},
      {
        verify: { ok: false, problems: ["p1"], skipped: [{ path: "/s/old/big", bytes: 2_500_999 }] },
        environmentThreads: ["other"],
      },
    );
    fakes.threads.new = { ...fakes.threads.new!, failed: true };
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state.step).toBe("moved");
    expect(state.blockedBy).toEqual([
      "p1",
      "Не скопировано: /s/old/big (2 МБ)",
      "Новый тред завершился сбоем",
      "Окружение не занято новым тредом",
    ]);
    expect(fakes.calls).not.toContain("archive:old");
  });

  it("keeps waiting while an existing manifest is unreadable before the deadline", async () => {
    const fakes = createFakes(
      {},
      { verify: { ok: false, problems: ["Манифест копирования не читается"], skipped: [] } },
    );
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState());
    expect(stored(fakes)).toEqual(waitingState());
    expect(fakes.calls).toEqual(["get:old", "get:new", EXISTS_MANIFEST, VERIFY]);
  });

  it("reports an unreadable manifest once the deadline has passed", async () => {
    const fakes = createFakes(
      {},
      { verify: { ok: false, problems: ["Манифест копирования не читается"], skipped: [] } },
    );
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    fakes.clock.now = 1000 + 1_800_001;
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "moved", blockedBy: ["Манифест копирования не читается"] }));
  });

  it("archives when everything checks out and auto-archive is on", async () => {
    const fakes = createFakes({}, { children: ["c1"] });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "archived" }));
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual([
      "get:old",
      "get:new",
      EXISTS_MANIFEST,
      VERIFY,
      "environmentThreads:e",
      "children:old",
      "reparent:c1->new",
      "archiveCascade:old",
      "archive:old",
    ]);
  });

  it("does not reparent a child that already is the new thread", async () => {
    const fakes = createFakes({}, { children: ["new", "c1"], cascade: ["old"] });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    await advanceTransfer("old", fakes.ports);
    expect(fakes.calls.slice(-4)).toEqual(["children:old", "reparent:c1->new", "archiveCascade:old", "archive:old"]);
  });

  it("does not archive when auto-archive is off", async () => {
    const fakes = createFakes({}, { children: ["c1"] });
    fakes.ports.autoArchive = false;
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "moved", blockedBy: ["Автоархивация выключена"] }));
    expect(fakes.calls).toEqual([
      "get:old",
      "get:new",
      EXISTS_MANIFEST,
      VERIFY,
      "environmentThreads:e",
    ]);
  });

  it("lists skipped directories and verification problems", async () => {
    const fakes = createFakes(
      {},
      {
        verify: {
          ok: false,
          problems: ["Размер не совпал: a.txt"],
          skipped: [{ path: "/s/old/large-v3", bytes: 4_100_000_000 }],
        },
      },
    );
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state.step).toBe("moved");
    expect(state.blockedBy).toEqual([
      "Размер не совпал: a.txt",
      "Не скопировано: /s/old/large-v3 (4100 МБ)",
    ]);
    expect(fakes.calls).not.toContain("archive:old");
  });

  it("blocks the archive when verification fails without details", async () => {
    const fakes = createFakes({}, { children: ["c1"], verify: { ok: false, problems: [], skipped: [] } });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "moved", blockedBy: ["Сверка копирования не прошла"] }));
    expect(fakes.calls).toEqual([
      "get:old",
      "get:new",
      EXISTS_MANIFEST,
      VERIFY,
      "environmentThreads:e",
    ]);
  });

  it("lists every reason in a fixed order", async () => {
    const fakes = createFakes(
      {},
      {
        verify: {
          ok: false,
          problems: ["p1", "p2"],
          skipped: [{ path: "/s/old/big", bytes: 2_500_999 }],
        },
        environmentThreads: ["other"],
        children: ["c1", "c2"],
      },
    );
    fakes.ports.autoArchive = false;
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state.blockedBy).toEqual([
      "p1",
      "p2",
      "Не скопировано: /s/old/big (2 МБ)",
      "Окружение не занято новым тредом",
      "Автоархивация выключена",
    ]);
    expect(state.step).toBe("moved");
    expect(fakes.calls).not.toContain("children:old");
    expect(fakes.calls).not.toContain("archiveCascade:old");
  });

  it("moves a plain child and an owned child, then does not archive because the owned one stays in the cascade", async () => {
    const fakes = createFakes({}, { children: ["c1", "c2"], owned: ["c2"] });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(
      waitingState({ step: "moved", blockedBy: ["Архивация заберёт другие треды: 1"] }),
    );
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual([
      "get:old",
      "get:new",
      EXISTS_MANIFEST,
      VERIFY,
      "environmentThreads:e",
      "children:old",
      "reparent:c1->new",
      "reparent:c2->new",
      "archiveCascade:old",
    ]);
  });

  it("moves two plain children and then archives, because nothing else is left in the cascade", async () => {
    const fakes = createFakes({}, { children: ["c1", "c2"] });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "archived" }));
    expect(fakes.calls.slice(-5)).toEqual([
      "children:old",
      "reparent:c1->new",
      "reparent:c2->new",
      "archiveCascade:old",
      "archive:old",
    ]);
  });

  it("is harmless to retry: a child already under the new thread is moved again, once per call", async () => {
    const fakes = createFakes({}, { children: ["c1", "c2"], owned: ["c2"] });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    await advanceTransfer("old", fakes.ports);
    seed(fakes, waitingState({ step: "moved", blockedBy: ["Архивация заберёт другие треды: 1"] }));
    const again = await archiveMoved("old", fakes.ports);
    expect(again.step).toBe("moved");
    expect(again.blockedBy).toEqual(["Архивация заберёт другие треды: 1"]);
    expect(fakes.calls.filter((call) => call === "reparent:c1->new")).toHaveLength(2);
    expect(fakes.calls).not.toContain("archive:old");
  });

  it("records a port failure and keeps the new thread id", async () => {
    const fakes = createFakes({}, { throwOn: { archive: "boom" } });
    fakes.files.add(MANIFEST);
    seed(fakes, waitingState());
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "failed", error: "boom" }));
    expect(stored(fakes)).toEqual(state);
  });

  it("records a port failure before the spawn", async () => {
    const fakes = createFakes({}, { throwOn: { get: "no host" } });
    seed(fakes, waitingState({ step: "spawning", newThreadId: null, copyDeadlineAt: null }));
    const state = await advanceTransfer("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "failed", error: "no host", newThreadId: null, copyDeadlineAt: null }));
  });
});

describe("archiveMoved", () => {
  const moved = (): TransferState => waitingState({ step: "moved", blockedBy: ["Автоархивация выключена"] });

  it("throws when no transfer was started", async () => {
    const fakes = createFakes();
    await expect(archiveMoved("old", fakes.ports)).rejects.toThrow("Перенос не начат");
  });

  it("archives only from the moved step", async () => {
    const fakes = createFakes({}, { children: ["c1"] });
    seed(fakes, moved());
    const state = await archiveMoved("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "archived" }));
    expect(fakes.calls).toEqual([
      "children:old",
      "reparent:c1->new",
      "archiveCascade:old",
      "archive:old",
    ]);

    const other = createFakes();
    seed(other, waitingState());
    const unchanged = await archiveMoved("old", other.ports);
    expect(unchanged).toEqual(waitingState());
    expect(other.calls).toEqual([]);
  });

  it("moves the children, then refuses when the cascade would still take other threads", async () => {
    const fakes = createFakes({}, { children: ["c1", "c2"], owned: ["c1", "c2"] });
    seed(fakes, moved());
    const state = await archiveMoved("old", fakes.ports);
    expect(state).toEqual(
      waitingState({ step: "moved", blockedBy: ["Архивация заберёт другие треды: 2"] }),
    );
    expect(stored(fakes)).toEqual(state);
    expect(fakes.calls).toEqual([
      "children:old",
      "reparent:c1->new",
      "reparent:c2->new",
      "archiveCascade:old",
    ]);
  });

  it("records a port failure", async () => {
    const fakes = createFakes({}, { throwOn: { archive: "boom" } });
    seed(fakes, moved());
    const state = await archiveMoved("old", fakes.ports);
    expect(state).toEqual(waitingState({ step: "failed", error: "boom", blockedBy: ["Автоархивация выключена"] }));
  });

  it("fails closed when the moved state has no new thread", async () => {
    const fakes = createFakes({}, { children: ["c1"] });
    seed(fakes, waitingState({ step: "moved", newThreadId: null, blockedBy: ["Автоархивация выключена"] }));
    const state = await archiveMoved("old", fakes.ports);
    expect(state).toEqual(
      waitingState({
        step: "failed",
        newThreadId: null,
        blockedBy: ["Автоархивация выключена"],
        error: "Нет нового треда для перепривязки",
      }),
    );
    expect(fakes.calls).toEqual([]);
  });
});
