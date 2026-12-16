import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { createThreadsPort } from "../../src/adapters/bb/threads-port.ts";

type Status = "idle" | "active" | "error" | "starting";

interface EventWait {
  /** One answer per call of events.wait; `null` is an expired wait. */
  answers: ({ seq: number; status: "completed" | "failed" | "interrupted" } | null)[];
  clock: { t: number };
  /** An expired wait that returns at once, without moving the clock. */
  instant?: boolean;
}

function fakeSdk(
  opts: {
    status?: Status;
    /** One status per call of threads.get; the last one repeats. */
    statuses?: Status[];
    wait?: () => Promise<unknown>;
    environmentId?: string | null;
    model?: string | null;
    sendResult?: unknown;
    deleteFails?: boolean;
    eventWait?: EventWait;
  } = {},
) {
  const calls: { path: string; args: unknown }[] = [];
  const record = <T>(path: string, result: T) => async (args: unknown): Promise<T> => {
    calls.push({ path, args });
    return result;
  };
  const sdk = {
    threads: {
      get: async (args: unknown) => {
        calls.push({ path: "get", args });
        return makeThreadResponse({
          id: "thr_old",
          projectId: "proj_1",
          environmentId: opts.environmentId === undefined ? "env_1" : opts.environmentId,
          providerId: "codex",
          title: "Старый",
          parentThreadId: "thr_par",
          sectionId: "sec_1",
          status: (opts.statuses && (opts.statuses.length > 1 ? opts.statuses.shift() : opts.statuses[0])) ?? opts.status ?? "idle",
        });
      },
      defaultExecutionOptions: async () =>
        opts.model === null
          ? null
          : { model: opts.model ?? "gpt-x", permissionMode: "auto", reasoningLevel: "high", serviceTier: "default", source: "client/thread/start" },
      storageLocation: async () => ({ hostId: "host_a", storageRootPath: "/s/thr_old" }),
      wait: async (args: unknown) => {
        calls.push({ path: "wait", args });
        return opts.wait ? opts.wait() : { matched: true };
      },
      send: record("send", opts.sendResult ?? { delivery: "sent", ok: true }),
      timeline: async (args: unknown) => {
        calls.push({ path: "timeline", args });
        return { maxSeq: 100 };
      },
      queuedMessages: {
        delete: async (args: unknown) => {
          calls.push({ path: "deleteQueued", args });
          if (opts.deleteFails) throw new Error("gone");
          return { ok: true };
        },
      },
      events: {
        wait: async (args: { waitMs: string }) => {
          calls.push({ path: "eventsWait", args });
          const answer = opts.eventWait?.answers.shift() ?? null;
          if (answer === null && opts.eventWait && !opts.eventWait.instant) opts.eventWait.clock.t += Number(args.waitMs);
          return answer === null ? null : { seq: answer.seq, type: "turn/completed", data: { status: answer.status, providerThreadId: null } };
        },
      },
      stop: record("stop", { ok: true }),
      archive: record("archive", { archivedThreadIds: ["thr_old"], ok: true }),
      update: record("update", makeThreadResponse()),
      spawn: record("spawn", makeThreadResponse({ id: "thr_new" })),
      list: async (args: { offset?: number }) => {
        calls.push({ path: "list", args });
        return (args.offset ?? 0) === 0
          ? Array.from({ length: 200 }, (_, i) => makeThreadResponse({ id: `t${i}` }))
          : [makeThreadResponse({ id: "last" })];
      },
      experimental_listCascade: async (args: { threadIds: string[] }) => {
        calls.push({ path: "cascade", args });
        return { threads: args.threadIds[0] === "thr_unknown" ? [] : [{ threadId: args.threadIds[0], cascadeThreadIds: ["thr_old", "thr_x"] }] };
      },
    },
  };
  return { sdk: sdk as never, calls };
}

describe("get", () => {
  it("maps a thread, its model and its storage", async () => {
    const { sdk } = fakeSdk();
    expect(await createThreadsPort(sdk).get("thr_old")).toEqual({
      id: "thr_old",
      title: "Старый",
      busy: false,
      failed: false,
      projectId: "proj_1",
      environmentId: "env_1",
      providerId: "codex",
      model: "gpt-x",
      parentThreadId: "thr_par",
      sectionId: "sec_1",
      hostId: "host_a",
      storageRoot: "/s/thr_old",
    });
  });

  it("treats everything but idle and error as busy, and error as failed", async () => {
    expect(await createThreadsPort(fakeSdk({ status: "active" }).sdk).get("thr_old")).toMatchObject({ busy: true, failed: false });
    expect(await createThreadsPort(fakeSdk({ status: "starting" }).sdk).get("thr_old")).toMatchObject({ busy: true, failed: false });
    expect(await createThreadsPort(fakeSdk({ status: "error" }).sdk).get("thr_old")).toMatchObject({ busy: false, failed: true });
  });

  it("has no model when the thread has no execution options", async () => {
    expect(await createThreadsPort(fakeSdk({ model: null }).sdk).get("thr_old")).toMatchObject({ model: null });
  });

  it("refuses a thread without an environment", async () => {
    await expect(createThreadsPort(fakeSdk({ environmentId: null }).sdk).get("thr_old")).rejects.toThrow(
      "У треда нет окружения: перенос невозможен.",
    );
  });
});

describe("sendPrompt and spawn", () => {
  it("sends one text item and starts a turn", async () => {
    const { sdk, calls } = fakeSdk();
    await createThreadsPort(sdk).sendPrompt("thr_old", "привет");
    expect(calls).toEqual([
      { path: "timeline", args: { threadId: "thr_old", summaryOnly: "true", segmentLimit: "1" } },
      { path: "send", args: { threadId: "thr_old", mode: "start", input: [{ type: "text", text: "привет", mentions: [] }] } },
    ]);
  });

  it("spawns into the same environment and leaves out what is unset", async () => {
    const { sdk, calls } = fakeSdk();
    const base = { projectId: "p", environmentId: "e", providerId: "codex", title: "T", prompt: "go" };
    expect(await createThreadsPort(sdk).spawn({ ...base, model: null, parentThreadId: null, sectionId: null })).toEqual({ threadId: "thr_new" });
    await createThreadsPort(sdk).spawn({ ...base, model: "m", parentThreadId: "par", sectionId: "sec" });
    expect(calls.map((c) => c.args)).toEqual([
      { environment: { type: "reuse", environmentId: "e" }, projectId: "p", providerId: "codex", title: "T", prompt: "go" },
      {
        environment: { type: "reuse", environmentId: "e" },
        projectId: "p",
        providerId: "codex",
        model: "m",
        title: "T",
        prompt: "go",
        parentThreadId: "par",
        sectionId: "sec",
      },
    ]);
  });
});

describe("waitIdle", () => {
  it("is idle when the wait matched and the thread is idle", async () => {
    const { sdk, calls } = fakeSdk({ statuses: ["active", "idle"] });
    expect(await createThreadsPort(sdk).waitIdle("thr_old", 5000)).toBe("idle");
    expect(calls.find((c) => c.path === "wait")).toEqual({
      path: "wait",
      args: { threadId: "thr_old", status: "idle", timeoutMs: 5000 },
    });
  });

  it("returns at once when the thread is already idle, without waiting", async () => {
    const { sdk, calls } = fakeSdk({ status: "idle" });
    expect(await createThreadsPort(sdk).waitIdle("thr_old", 5000)).toBe("idle");
    expect(calls.map((c) => c.path)).toEqual(["get"]);
  });

  it("is failed when the thread ended in error", async () => {
    const { sdk, calls } = fakeSdk({ status: "error" });
    expect(await createThreadsPort(sdk).waitIdle("thr_old", 5000)).toBe("failed");
    expect(calls.map((c) => c.path)).toEqual(["get"]);
  });

  it("is timeout when the wait result has no match and the thread is busy", async () => {
    expect(await createThreadsPort(fakeSdk({ status: "active", wait: async () => ({}) }).sdk).waitIdle("thr_old", 5000)).toBe("timeout");
  });

  it("is timeout when the wait is rejected as a timeout and the thread is busy", async () => {
    const wait = async () => {
      throw Object.assign(new Error("wait timed out after 5000ms"), { name: "TimeoutError" });
    };
    expect(await createThreadsPort(fakeSdk({ status: "active", wait }).sdk).waitIdle("thr_old", 5000)).toBe("timeout");
  });

  it("is idle when the timeout came just as the thread became idle", async () => {
    const wait = async () => {
      throw new Error("Timed out waiting for thread");
    };
    expect(await createThreadsPort(fakeSdk({ statuses: ["active", "idle"], wait }).sdk).waitIdle("thr_old", 5000)).toBe("idle");
  });

  it("passes a rejection that is not a timeout on", async () => {
    const wait = async () => {
      throw new Error("thread not found");
    };
    await expect(createThreadsPort(fakeSdk({ status: "active", wait }).sdk).waitIdle("thr_old", 5000)).rejects.toThrow("thread not found");
  });
});

describe("tree operations", () => {
  it("lists every page of children and environment threads", async () => {
    const { sdk, calls } = fakeSdk();
    const ids = await createThreadsPort(sdk).children("thr_old");
    expect(ids).toHaveLength(201);
    expect(ids.at(-1)).toBe("last");
    expect(calls.map((c) => c.args)).toEqual([
      { parentThreadId: "thr_old", includeHidden: true, limit: 200, offset: 0 },
      { parentThreadId: "thr_old", includeHidden: true, limit: 200, offset: 200 },
    ]);
    const inEnvironment = await createThreadsPort(fakeSdk().sdk).environmentThreads("env_1");
    expect(inEnvironment).toHaveLength(201);
  });

  it("moves a child under a new parent", async () => {
    const { sdk, calls } = fakeSdk();
    await createThreadsPort(sdk).reparent("child", "thr_new");
    expect(calls).toEqual([{ path: "update", args: { threadId: "child", parentThreadId: "thr_new" } }]);
  });

  it("reads the archive cascade of the thread", async () => {
    const { sdk, calls } = fakeSdk();
    expect(await createThreadsPort(sdk).archiveCascade("thr_old")).toEqual(["thr_old", "thr_x"]);
    expect(calls).toEqual([{ path: "cascade", args: { threadIds: ["thr_old"], action: "archive" } }]);
  });

  it("does not guess when the cascade of the thread is not reported", async () => {
    await expect(createThreadsPort(fakeSdk().sdk).archiveCascade("thr_unknown")).rejects.toThrow(
      "Не удалось определить, какие треды заберёт архивация.",
    );
  });

  it("stops and archives by thread id", async () => {
    const { sdk, calls } = fakeSdk();
    const port = createThreadsPort(sdk);
    await port.stop("thr_old");
    await port.archive("thr_old");
    expect(calls).toEqual([
      { path: "stop", args: { threadId: "thr_old" } },
      { path: "archive", args: { threadId: "thr_old" } },
    ]);
  });
});

const QUEUED = {
  delivery: "queued",
  ok: true,
  queuedMessage: { id: "q1" },
};

describe("a prompt that was not started", () => {
  it("rejects a queued prompt after taking it out of the queue, and never waits", async () => {
    const { sdk, calls } = fakeSdk({ sendResult: QUEUED });
    const port = createThreadsPort(sdk);
    await expect(port.sendPrompt("thr_old", "привет")).rejects.toThrow(
      "Задание не стартовало: тред поставил его в очередь. Оно убрано из очереди, повторите перенос позже.",
    );
    expect(calls.map((c) => c.path)).toEqual(["timeline", "send", "deleteQueued"]);
    expect(calls[2]?.args).toEqual({ threadId: "thr_old", queuedMessageId: "q1" });
    // no turn was recorded for the thread, so a wait falls back to the status
    expect(await port.waitIdle("thr_old", 5000)).toBe("idle");
    expect(calls.some((c) => c.path === "eventsWait")).toBe(false);
  });

  it("says so when the queued prompt could not be taken back", async () => {
    const { sdk } = fakeSdk({ sendResult: QUEUED, deleteFails: true });
    await expect(createThreadsPort(sdk).sendPrompt("thr_old", "привет")).rejects.toThrow(
      "Задание не стартовало: тред поставил его в очередь, убрать не удалось. Задание осталось в очереди старого треда.",
    );
  });
});

describe("waitIdle after a prompt", () => {
  const completion = (status: "completed" | "failed" | "interrupted", seq = 105) => ({ seq, status });

  it("waits for the turn that follows the prompt even though the status already reads idle", async () => {
    const clock = { t: 0 };
    const eventWait: EventWait = { answers: [null, null, completion("completed")], clock };
    const { sdk, calls } = fakeSdk({ status: "idle", eventWait });
    const port = createThreadsPort(sdk, { now: () => clock.t });
    await port.sendPrompt("thr_old", "привет");
    expect(await port.waitIdle("thr_old", 100_000)).toBe("idle");
    const waits = calls.filter((c) => c.path === "eventsWait");
    expect(waits).toHaveLength(3);
    expect(waits[0]?.args).toEqual({ threadId: "thr_old", type: "turn/completed", afterSeq: "100", waitMs: "30000" });
    expect(calls.some((c) => c.path === "wait")).toBe(false);
  });

  it("maps a failed and an interrupted turn", async () => {
    for (const [status, expected] of [["failed", "failed"], ["interrupted", "idle"]] as const) {
      const clock = { t: 0 };
      const { sdk } = fakeSdk({ eventWait: { answers: [completion(status)], clock } });
      const port = createThreadsPort(sdk, { now: () => clock.t });
      await port.sendPrompt("thr_old", "x");
      expect(await port.waitIdle("thr_old", 100_000)).toBe(expected);
    }
  });

  it("times out when no turn completes before the deadline, in waits no longer than what is left", async () => {
    const clock = { t: 0 };
    const eventWait: EventWait = { answers: [], clock };
    const { sdk, calls } = fakeSdk({ eventWait });
    const port = createThreadsPort(sdk, { now: () => clock.t });
    await port.sendPrompt("thr_old", "x");
    expect(await port.waitIdle("thr_old", 70_000)).toBe("timeout");
    expect(calls.filter((c) => c.path === "eventsWait").map((c) => (c.args as { waitMs: string }).waitMs)).toEqual([
      "30000",
      "30000",
      "10000",
    ]);
  });

  it("sleeps a second after a wait that returned at once, so it never spins hot", async () => {
    const clock = { t: 0 };
    const sleeps: number[] = [];
    const eventWait: EventWait = { answers: [], clock, instant: true };
    const { sdk, calls } = fakeSdk({ eventWait });
    const port = createThreadsPort(sdk, {
      now: () => clock.t,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock.t += ms;
      },
    });
    await port.sendPrompt("thr_old", "x");
    expect(await port.waitIdle("thr_old", 5000)).toBe("timeout");
    expect(sleeps).toEqual([1000, 1000, 1000, 1000, 1000]);
    expect(calls.filter((c) => c.path === "eventsWait").map((c) => (c.args as { waitMs: string }).waitMs)).toEqual([
      "5000",
      "4000",
      "3000",
      "2000",
      "1000",
    ]);
  });

  it("does not sleep after a wait that took its full time", async () => {
    const clock = { t: 0 };
    const sleeps: number[] = [];
    const { sdk } = fakeSdk({ eventWait: { answers: [], clock } });
    const port = createThreadsPort(sdk, { now: () => clock.t, sleep: async (ms) => void sleeps.push(ms) });
    await port.sendPrompt("thr_old", "x");
    expect(await port.waitIdle("thr_old", 70_000)).toBe("timeout");
    expect(sleeps).toEqual([]);
  });

  it("uses the recorded turn once: a second wait falls back to the status", async () => {
    const clock = { t: 0 };
    const { sdk, calls } = fakeSdk({ status: "idle", eventWait: { answers: [completion("completed")], clock } });
    const port = createThreadsPort(sdk, { now: () => clock.t });
    await port.sendPrompt("thr_old", "x");
    expect(await port.waitIdle("thr_old", 5000)).toBe("idle");
    expect(await port.waitIdle("thr_old", 5000)).toBe("idle");
    expect(calls.filter((c) => c.path === "eventsWait")).toHaveLength(1);
    // The thread already reads idle, so the second wait does not ask the host to wait at all.
    expect(calls.filter((c) => c.path === "wait")).toHaveLength(0);
  });

  it("does not send a prompt it cannot place in the event order", async () => {
    const { sdk, calls } = fakeSdk();
    (sdk as { threads: { timeline: unknown } }).threads.timeline = async () => {
      throw new Error("down");
    };
    await expect(createThreadsPort(sdk).sendPrompt("thr_old", "x")).rejects.toThrow(
      "Не удалось определить позицию в журнале треда: задание не отправлено.",
    );
    expect(calls.some((c) => c.path === "send")).toBe(false);
  });
});
