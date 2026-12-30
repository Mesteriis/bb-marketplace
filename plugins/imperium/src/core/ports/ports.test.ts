import { describe, expect, it } from "vitest";
import * as ports from "./index.ts";
import {
  ADAPTER_ERROR_CODES,
  ADAPTER_ERROR_REASONS,
  AdapterErrorSchema,
  ImperiumMetadataFromHostSchema,
  ImperiumMetadataSchema,
  ImperiumThreadMetadataSchema,
  ThreadEventSchema,
  ThreadSnapshotSchema,
  ThreadStatusSchema,
  THREAD_STATUSES,
  adapterError,
  threadStatusFromHost,
} from "./index.ts";

const VALID_DISPATCH = {
  clusterId: "c1", dispatchId: "d1", assignmentId: "a1", attemptId: "t1", epoch: 3, fence: 1, payloadHash: "h1",
};

describe("AdapterError (C-PORTS-1 1.0, ADR-0004 §2а.3)", () => {
  it("the closed code list is exactly these five", () => {
    expect([...ADAPTER_ERROR_CODES]).toEqual([
      "AdapterUnsupported", "AdapterTimeout", "AdapterRejected", "AdapterUnavailable", "AdapterUnknownOutcome",
    ]);
  });

  it("the closed reason list is exactly these eight", () => {
    expect([...ADAPTER_ERROR_REASONS]).toEqual([
      "invalid_request", "dispatch_hook_failed", "local_parent_only", "thread_not_found", "artifact_store_unavailable", "key_missing", "key_file_mode",
      "invalid_response",
    ]);
  });

  it("invalid_response is a reason, invalid_reply is not (P3C-02e)", () => {
    expect(AdapterErrorSchema.safeParse({ code: "AdapterRejected", message: "x", reason: "invalid_response" }).success).toBe(true);
    expect(AdapterErrorSchema.safeParse({ code: "AdapterRejected", message: "x", reason: "invalid_reply" }).success).toBe(false);
  });

  it("beforeCreation:false is kept, not dropped (QA-T091-03, M35)", () => {
    expect(adapterError("AdapterRejected", "x", { beforeCreation: false })).toEqual({ code: "AdapterRejected", message: "x", beforeCreation: false });
    expect(Object.keys(adapterError("AdapterRejected", "x", { beforeCreation: false }))).toEqual(["code", "message", "beforeCreation"]);
    expect(adapterError("AdapterRejected", "x", { originalDetail: "" })).toEqual({ code: "AdapterRejected", message: "x", originalDetail: "" });
  });

  it("keeps the original host detail, reason and before_creation (R06-03)", () => {
    const error = adapterError("AdapterRejected", "host refused", {
      originalDetail: '{"status":502,"code":"dispatch_hook_failed"}',
      beforeCreation: true,
      reason: "dispatch_hook_failed",
    });
    expect(error).toEqual({
      code: "AdapterRejected",
      message: "host refused",
      originalDetail: '{"status":502,"code":"dispatch_hook_failed"}',
      beforeCreation: true,
      reason: "dispatch_hook_failed",
    });
    expect(AdapterErrorSchema.parse(error)).toEqual(error);
  });

  it("omits fields that were not given", () => {
    expect(adapterError("AdapterTimeout", "slow")).toEqual({ code: "AdapterTimeout", message: "slow" });
    expect(Object.keys(adapterError("AdapterTimeout", "slow", {}))).toEqual(["code", "message"]);
  });

  it("the schema rejects an unknown code, an unknown reason and unknown keys", () => {
    expect(AdapterErrorSchema.safeParse({ code: "AdapterBroken", message: "x" }).success).toBe(false);
    expect(AdapterErrorSchema.safeParse({ code: "AdapterTimeout", message: "x", reason: "weird" }).success).toBe(false);
    expect(AdapterErrorSchema.safeParse({ code: "AdapterTimeout", message: "x", raw: {} }).success).toBe(false);
  });
});

describe("thread status: host -> port, literal table (ADR-0004 §2а.1)", () => {
  it("the port vocabulary is exactly these seven; `failed` is not in it", () => {
    expect([...THREAD_STATUSES]).toEqual(["active", "error", "idle", "pending", "starting", "stopping", "unknown"]);
    expect(ThreadStatusSchema.safeParse("failed").success).toBe(false);
    for (const s of ["active", "error", "idle", "pending", "starting", "stopping", "unknown"]) {
      expect(ThreadStatusSchema.safeParse(s).success, s).toBe(true);
    }
  });

  it.each([
    ["active", "active"], ["starting", "starting"], ["pending", "pending"], ["stopping", "stopping"],
    ["idle", "idle"], ["error", "error"],
  ])("host %s -> port %s", (host, expected) => {
    expect(threadStatusFromHost(host)).toBe(expected);
  });

  it.each([["failed"], ["archived"], [""], [null], [undefined], [42], [{}]])("a value the host may add later (%s) -> unknown, no exception", (host) => {
    expect(threadStatusFromHost(host)).toBe("unknown");
  });
});

describe("domain thread type does not leak the host DTO (check 1)", () => {
  it("ThreadSnapshot keys are exactly the ADR-0004 §2а.2 list; hostId is not in it", () => {
    expect(Object.keys(ThreadSnapshotSchema.shape).sort()).toEqual([
      "archivedAt", "deletedAt", "environmentId", "failedTurn", "id", "imperium", "lifecycleOwnerThreadId", "model",
      "parentThreadId", "projectId", "providerId", "status", "title", "visibility",
    ]);
  });

  const row = {
    id: "thr_1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code",
    model: null, status: "idle", failedTurn: null, title: null, visibility: "visible", environmentId: null,
    archivedAt: null, deletedAt: null, imperium: { state: "absent" },
  };

  it("a host-shaped row with extra keys is refused; the domain row is accepted", () => {
    expect(ThreadSnapshotSchema.safeParse(row).success).toBe(true);
    expect(ThreadSnapshotSchema.safeParse({ ...row, hostId: "h", runtime: {} }).success).toBe(false);
  });

  it("status `failed` and a malformed failedTurn are refused", () => {
    expect(ThreadSnapshotSchema.safeParse({ ...row, status: "failed" }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...row, failedTurn: { inputAccepted: true } }).success).toBe(false);
    expect(
      ThreadSnapshotSchema.safeParse({ ...row, failedTurn: { inputAccepted: true, retryQueued: false, turnRequestId: "r1" } }).success,
    ).toBe(true);
  });

  it("ThreadEvent keys are seq, type, at, text, detail", () => {
    expect(Object.keys(ThreadEventSchema.shape).sort()).toEqual(["at", "detail", "seq", "text", "type"]);
  });
});

describe("plugin metadata from the host is untrusted input: four states, no exception (ADR-0004 §2а.4, check 7)", () => {
  const MIRROR = "imperium-mirror";
  const parse = (pluginMetadata: unknown, providerId: string | null = "claude-code") =>
    ImperiumMetadataFromHostSchema.parse({ pluginMetadata, providerId });

  it("valid seven keys -> dispatch", () => {
    expect(parse({ imperium: VALID_DISPATCH })).toEqual({ state: "dispatch", value: VALID_DISPATCH });
  });
  it("nothing -> absent (null, undefined, empty object, other namespace)", () => {
    expect(parse(null)).toEqual({ state: "absent" });
    expect(parse(undefined)).toEqual({ state: "absent" });
    expect(parse({})).toEqual({ state: "absent" });
    expect(parse({ other: { x: 1 } })).toEqual({ state: "absent" });
  });
  it("kind=mirror without dispatch keys and with providerId=imperium-mirror -> mirror", () => {
    expect(parse({ imperium: { kind: "mirror" } }, MIRROR)).toEqual({ state: "mirror" });
  });
  it("kind=mirror on any other provider, or with any dispatch key -> invalid (F-25)", () => {
    expect(parse({ imperium: { kind: "mirror" } }, "claude-code")).toEqual({ state: "invalid", raw: { kind: "mirror" } });
    expect(parse({ imperium: { kind: "mirror" } }, null)).toEqual({ state: "invalid", raw: { kind: "mirror" } });
    const withKeys = { ...VALID_DISPATCH, kind: "mirror" };
    expect(parse({ imperium: withKeys }, MIRROR)).toEqual({ state: "invalid", raw: withKeys });
    expect(parse({ imperium: { kind: "mirror", dispatchId: "d1" } }, MIRROR)).toEqual({ state: "invalid", raw: { kind: "mirror", dispatchId: "d1" } });
  });
  it("arrays and other non-objects as pluginMetadata -> invalid, never absent (QA-T091-03, M29)", () => {
    for (const raw of [[], [1], [{ imperium: VALID_DISPATCH }], 0, 7, true, false, "", "x"]) {
      expect(parse(raw), JSON.stringify(raw)).toEqual({ state: "invalid", raw });
    }
    expect(parse({ imperium: [] })).toEqual({ state: "invalid", raw: [] });
    expect(parse({ imperium: [{ kind: "mirror" }] }, MIRROR)).toEqual({ state: "invalid", raw: [{ kind: "mirror" }] });
  });
  it("garbage -> invalid with the raw value", () => {
    const missing = { imperium: { ...VALID_DISPATCH, payloadHash: undefined } };
    expect(parse(missing)).toEqual({ state: "invalid", raw: missing.imperium });
    expect(parse({ imperium: "text" })).toEqual({ state: "invalid", raw: "text" });
    expect(parse({ imperium: { ...VALID_DISPATCH, epoch: "3" } })).toEqual({ state: "invalid", raw: { ...VALID_DISPATCH, epoch: "3" } });
    expect(parse({ imperium: { ...VALID_DISPATCH, extra: 1 } })).toEqual({ state: "invalid", raw: { ...VALID_DISPATCH, extra: 1 } });
    expect(parse("not an object")).toEqual({ state: "invalid", raw: "not an object" });
    expect(parse({ imperium: null })).toEqual({ state: "invalid", raw: null });
  });
  it("kind=mirror with ANY single dispatch key is invalid, including fence (QA-T082-02 X2)", () => {
    for (const key of ["clusterId", "dispatchId", "assignmentId", "attemptId", "epoch", "fence", "payloadHash"]) {
      const own = { kind: "mirror", [key]: VALID_DISPATCH[key as keyof typeof VALID_DISPATCH] };
      expect(parse({ imperium: own }, MIRROR), key).toEqual({ state: "invalid", raw: own });
    }
  });
  it("every field of the seven is checked on its own (empty hash, negative or fractional epoch/fence, empty ids)", () => {
    const bad = (over: Record<string, unknown>) => parse({ imperium: { ...VALID_DISPATCH, ...over } }).state;
    expect(bad({ payloadHash: "" })).toBe("invalid");
    expect(bad({ epoch: -1 })).toBe("invalid");
    expect(bad({ epoch: 1.5 })).toBe("invalid");
    expect(bad({ fence: -1 })).toBe("invalid");
    expect(bad({ fence: 0.5 })).toBe("invalid");
    expect(bad({ clusterId: "" })).toBe("invalid");
    expect(bad({ dispatchId: "" })).toBe("invalid");
    expect(bad({ assignmentId: "" })).toBe("invalid");
    expect(bad({ attemptId: "" })).toBe("invalid");
    expect(bad({ epoch: 0, fence: 0 })).toBe("dispatch");
    expect(ImperiumThreadMetadataSchema.safeParse({ ...VALID_DISPATCH, epoch: -1 }).success).toBe(false);
  });
});

describe("the snapshot schema is domain-only and idempotent (F-20, check 7а)", () => {
  const base = {
    id: "thr_1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code",
    model: "claude-sonnet-5-5", status: "idle", failedTurn: null, title: "t", visibility: "visible", environmentId: null,
    archivedAt: null, deletedAt: null,
  } as const;
  const states = [
    { state: "absent" },
    { state: "dispatch", value: VALID_DISPATCH },
    { state: "mirror" },
    { state: "invalid", raw: { imperium: "garbage", n: [1, 2] } },
  ] as const;

  it.each(states)("re-parsing a ready snapshot with imperium %j does not change it", (imperium) => {
    const snapshot = { ...base, imperium };
    expect(ThreadSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(ThreadSnapshotSchema.parse(ThreadSnapshotSchema.parse(snapshot))).toEqual(snapshot);
  });

  it("the invalid and mirror states are closed: an extra key is refused (X7)", () => {
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "invalid", raw: 1, extra: true } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "mirror", extra: true } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "absent", extra: true } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "dispatch", value: VALID_DISPATCH, extra: true } }).success).toBe(false);
  });

  it("failedTurn needs all three fields, visibility is closed (X16, X17)", () => {
    const ft = { inputAccepted: true, retryQueued: false, turnRequestId: "r1" };
    const ok = { ...base, imperium: { state: "absent" } };
    expect(ThreadSnapshotSchema.safeParse({ ...ok, failedTurn: ft }).success).toBe(true);
    for (const key of ["inputAccepted", "retryQueued", "turnRequestId"]) {
      const { [key]: _drop, ...rest } = ft as Record<string, unknown>;
      expect(ThreadSnapshotSchema.safeParse({ ...ok, failedTurn: rest }).success, key).toBe(false);
    }
    expect(ThreadSnapshotSchema.safeParse({ ...ok, failedTurn: { ...ft, extra: 1 } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...ok, visibility: "bogus" }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...ok, visibility: "hidden" }).success).toBe(true);
  });

  it("raw host metadata and unknown states are refused by the snapshot", () => {
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { imperium: VALID_DISPATCH } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "dispatch" } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "dispatch", value: { dispatchId: "d" } } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: { state: "other" } }).success).toBe(false);
    expect(ThreadSnapshotSchema.safeParse({ ...base, imperium: null }).success).toBe(false);
  });

  it("the domain metadata schema itself is idempotent", () => {
    for (const s of states) expect(ImperiumMetadataSchema.parse(s)).toEqual(s);
  });
});

describe("ThreadEvent and AdapterError are pinned (QA-T068-01)", () => {
  const ev = { seq: 1, type: "client/turn/rejected", at: 5, text: null, detail: "command_failed: x" };
  it("text and detail are required, string or null", () => {
    expect(ThreadEventSchema.safeParse(ev).success).toBe(true);
    expect(ThreadEventSchema.safeParse({ ...ev, text: "m" }).success).toBe(true);
    const { detail: _d, ...noDetail } = ev;
    const { text: _t, ...noText } = ev;
    expect(ThreadEventSchema.safeParse(noDetail).success).toBe(false);
    expect(ThreadEventSchema.safeParse(noText).success).toBe(false);
    expect(ThreadEventSchema.safeParse({ ...ev, detail: undefined }).success).toBe(false);
    // C-PORTS-1 / ADR-0004 §2а.2: `detail: string | null` — null is a valid value (QA-T091-01, M18).
    expect(ThreadEventSchema.parse({ ...ev, detail: null }).detail).toBeNull();
    expect(ThreadEventSchema.parse({ ...ev, text: null }).text).toBeNull();
    expect(ThreadEventSchema.safeParse({ ...ev, detail: 5 }).success).toBe(false);
    expect(ThreadEventSchema.safeParse({ ...ev, extra: 1 }).success).toBe(false);
  });
  it("AdapterError keys are exactly these five", () => {
    expect(Object.keys(AdapterErrorSchema.shape).sort()).toEqual(["beforeCreation", "code", "message", "originalDetail", "reason"]);
  });
});

describe("the module exports no behaviour beyond pure constructors (C-PORTS-1 1.0)", () => {
  it("runtime export names are exactly these", () => {
    expect(Object.keys(ports).sort()).toEqual([
      "ADAPTER_ERROR_CODES", "ADAPTER_ERROR_REASONS", "AdapterErrorSchema", "CAPABILITY_DETAIL_CODES", "CapabilityRowSchema", "HOST_EVENT_NAMES",
      "ImperiumMetadataFromHostSchema", "ImperiumMetadataSchema", "ImperiumThreadMetadataSchema", "SpawnMetadataSchema", "THREAD_STATUSES", "ThreadEnvironmentSchema", "ThreadEventSchema", "ThreadSnapshotSchema", "ThreadStatusSchema",
      "adapterError", "threadStatusFromHost",
    ]);
  });
  it("adapterErrorForTimeout does not live in ports (the rule belongs to the adapter)", () => {
    expect("adapterErrorForTimeout" in ports).toBe(false);
  });
});
