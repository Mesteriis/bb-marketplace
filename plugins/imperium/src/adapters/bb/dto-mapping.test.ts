// P3C-02: чистые отображения DTO хоста BB (SDK 0.6.255) в типы порта. Ожидаемые значения — литералы из ADR-0004 §2а.
import { describe, expect, it } from "vitest";
import { ThreadSnapshotSchema } from "../../core/ports/index.ts";
import { createFakeBb, FakeBbConnectionLost, FakeBbHttpError } from "../../../tests/support/fake-bb.ts";
import {
  classifyHostError,
  eventFromHost,
  hostEnvironmentFromPort,
  snapshotFromHost,
} from "./dto-mapping.ts";

const METADATA = { clusterId: "c1", dispatchId: "d1", assignmentId: "a1", attemptId: "t1", epoch: 3, fence: 1, payloadHash: "h1" };

// Хостовые spawn/send вызывает только threads.ts (и threads.test.ts, ADR-0007 §3.4): здесь тред заводится через controls двойника.
async function hostThread() {
  const fake = createFakeBb();
  const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
  fake.controls.setPluginMetadata(id, { imperium: METADATA });
  return { fake, created: await fake.sdk.threads.get({ threadId: id }) };
}

describe("classifyHostError (ADR-0004 §2а.3, §2 «таймаут mutating → unknown»)", () => {
  it("HTTP 400 invalid_request → AdapterRejected, reason invalid_request, оригинал тела без изменений", () => {
    const e = new FakeBbHttpError(400, "invalid_request", "environment is required");
    expect(classifyHostError(e, { mutating: true, op: "spawn" })).toEqual({
      code: "AdapterRejected",
      message: "host rejected the request: 400 invalid_request",
      originalDetail: '{"status":400,"code":"invalid_request","message":"environment is required"}',
      reason: "invalid_request",
    });
  });
  it("HTTP 502 dispatch_hook_failed на spawn → AdapterRejected, beforeCreation=true, reason dispatch_hook_failed", () => {
    const e = new FakeBbHttpError(502, "dispatch_hook_failed", "message.dispatch hook returned an invalid decision");
    expect(classifyHostError(e, { mutating: true, op: "spawn" })).toEqual({
      code: "AdapterRejected",
      message: "host rejected the request: 502 dispatch_hook_failed",
      originalDetail: '{"status":502,"code":"dispatch_hook_failed","message":"message.dispatch hook returned an invalid decision"}',
      beforeCreation: true,
      reason: "dispatch_hook_failed",
    });
  });
  it("HTTP 404 на операции над тредом → AdapterRejected thread_not_found; на spawn причины нет", () => {
    const e = new FakeBbHttpError(404, "not_found", "thread x not found");
    expect(classifyHostError(e, { mutating: false, op: "thread" })).toMatchObject({ code: "AdapterRejected", reason: "thread_not_found" });
    expect(classifyHostError(e, { mutating: true, op: "spawn" })).not.toHaveProperty("reason");
  });
  it("HTTP 404 с кодом route_not_found — не «тред не найден»: AdapterUnsupported без reason", () => {
    const e = new FakeBbHttpError(404, "route_not_found", "no such route");
    expect(classifyHostError(e, { mutating: false, op: "thread" })).toEqual({
      code: "AdapterUnsupported",
      message: "host does not support the call: 404 route_not_found",
      originalDetail: '{"status":404,"code":"route_not_found","message":"no such route"}',
    });
  });
  it("HTTP 404 route_not_found изменяющего вызова → AdapterUnsupported с beforeCreation=true (M3, T121)", () => {
    const e = new FakeBbHttpError(404, "route_not_found", "no such route");
    const expected = {
      code: "AdapterUnsupported",
      message: "host does not support the call: 404 route_not_found",
      originalDetail: '{"status":404,"code":"route_not_found","message":"no such route"}',
      beforeCreation: true,
    };
    expect(classifyHostError(e, { mutating: true, op: "spawn" })).toEqual(expected);
    expect(classifyHostError(e, { mutating: true, op: "thread" })).toEqual(expected);
  });
  it("HTTP 501: чтение → AdapterUnsupported без beforeCreation; изменяющий вызов → с beforeCreation=true (R157-01)", () => {
    const e = new FakeBbHttpError(501, "not_implemented", "x");
    const base = { code: "AdapterUnsupported", message: "host does not support the call: 501", originalDetail: '{"status":501,"code":"not_implemented","message":"x"}' };
    expect(classifyHostError(e, { mutating: false, op: "thread" })).toEqual(base);
    expect(classifyHostError(e, { mutating: true, op: "thread" })).toEqual({ ...base, beforeCreation: true });
    expect(classifyHostError(e, { mutating: true, op: "spawn" })).toEqual({ ...base, beforeCreation: true });
  });
  it("потеря связи: mutating → AdapterUnknownOutcome, чтение → AdapterUnavailable", () => {
    expect(classifyHostError(new FakeBbConnectionLost(), { mutating: true, op: "spawn" })).toEqual({
      code: "AdapterUnknownOutcome",
      message: "outcome of the host call is unknown: connection lost: ECONNRESET",
      originalDetail: "connection lost: ECONNRESET",
    });
    expect(classifyHostError(new FakeBbConnectionLost(), { mutating: false, op: "thread" })).toEqual({
      code: "AdapterUnavailable",
      message: "host call failed: connection lost: ECONNRESET",
      originalDetail: "connection lost: ECONNRESET",
    });
  });
  it("HTTP 5xx без опознанной причины на mutating — неопределённость, а не отказ", () => {
    expect(classifyHostError(new FakeBbHttpError(503, "unavailable", "x"), { mutating: true, op: "spawn" }).code).toBe("AdapterUnknownOutcome");
    expect(classifyHostError(new FakeBbHttpError(503, "unavailable", "x"), { mutating: false, op: "thread" }).code).toBe("AdapterUnavailable");
  });
  it("HTTP 408 (таймаут запроса) — не отказ до действия: mutating → AdapterUnknownOutcome, чтение → AdapterTimeout (ADR-0004 §2а.5)", () => {
    const e = new FakeBbHttpError(408, "request_timeout", "x");
    expect(classifyHostError(e, { mutating: true, op: "spawn" }).code).toBe("AdapterUnknownOutcome");
    expect(classifyHostError(e, { mutating: false, op: "thread" }).code).toBe("AdapterTimeout");
  });
  it("нераспознаваемое значение (не Error) не бросает", () => {
    expect(classifyHostError("boom", { mutating: true, op: "thread" })).toEqual({
      code: "AdapterUnknownOutcome",
      message: "outcome of the host call is unknown: boom",
      originalDetail: "boom",
    });
  });
});

describe("snapshotFromHost (ADR-0004 §2а.1, §2а.2)", () => {
  it("ключи снимка — ровно литеральный список; снимок проходит ThreadSnapshotSchema и повторный разбор равен", async () => {
    const { created } = await hostThread();
    const snap = snapshotFromHost(created, { imperium: { state: "dispatch", value: METADATA }, model: "claude-sonnet-5-5" });
    expect(Object.keys(snap).sort()).toEqual([
      "archivedAt", "deletedAt", "environmentId", "failedTurn", "id", "imperium", "lifecycleOwnerThreadId", "model", "parentThreadId",
      "projectId", "providerId", "status", "title", "visibility",
    ]);
    expect(ThreadSnapshotSchema.parse(snap)).toEqual(snap);
    expect(snap).toEqual({
      id: "thr_fake_1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code",
      model: "claude-sonnet-5-5", status: "starting", failedTurn: null, title: "", visibility: "visible",
      environmentId: null, archivedAt: null, deletedAt: null, imperium: { state: "dispatch", value: METADATA },
    });
  });
  it("неизвестный статус хоста → unknown, без исключения", async () => {
    const { created } = await hostThread();
    const snap = snapshotFromHost({ ...created, status: "levitating" as never }, { imperium: { state: "absent" }, model: null });
    expect(snap.status).toBe("unknown");
  });
  it("error + failedTurn переносятся в снимок только тремя полями порта", async () => {
    const { created } = await hostThread();
    const snap = snapshotFromHost(
      { ...created, status: "error", failedTurn: { inputAccepted: true, retryQueued: false, turnRequestId: "req_1" } },
      { imperium: { state: "absent" }, model: null },
    );
    expect(snap.status).toBe("error");
    expect(snap.failedTurn).toEqual({ inputAccepted: true, retryQueued: false, turnRequestId: "req_1" });
  });
});

describe("eventFromHost", () => {
  it("client/turn/requested несёт text; client/turn/rejected — detail «причина: сообщение»", async () => {
    const fake = createFakeBb({ unlaunchableProviders: ["claude-code"] });
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
    fake.controls.settleTurns();
    const rows = await fake.sdk.threads.events.list({ threadId: id });
    const withText = rows.map((r) =>
      r.type === "client/turn/requested" ? { ...r, data: { ...r.data, input: [{ type: "text" as const, text: "go ⟦imperium:msg:m1⟧", mentions: [] }] } } : r,
    );
    expect(withText.map(eventFromHost)).toEqual([
      { seq: 1, type: "system/thread-provisioning", at: 0, text: null, detail: null },
      { seq: 2, type: "client/turn/requested", at: 0, text: "go ⟦imperium:msg:m1⟧", detail: null },
      { seq: 3, type: "client/turn/rejected", at: 0, text: null, detail: "command_failed: bb could not find the Claude Code CLI" },
    ]);
  });
});

describe("hostEnvironmentFromPort", () => {
  it("три варианта порта передаются в SDK без искажений (литералы ADR-0004 §2а.2)", () => {
    expect(hostEnvironmentFromPort({ type: "project-default" })).toEqual({ type: "project-default" });
    expect(hostEnvironmentFromPort({ type: "reuse", environmentId: "env1" })).toEqual({ type: "reuse", environmentId: "env1" });
    expect(
      hostEnvironmentFromPort({ type: "host", hostId: "h7", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } } }),
    ).toEqual({ type: "host", hostId: "h7", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } } });
  });
});
