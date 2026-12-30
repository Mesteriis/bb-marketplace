// P3D-02: хэш запроса запуска (ADR-0005 §1 п.1–2). Ожидаемое значение — sha256 канонического JSON, посчитанного вручную
// внешней утилитой `shasum -a 256` от строки ниже, а не нашей функцией.
import { describe, expect, it } from "vitest";
import { spawnPayloadHash } from "./payload-hash.ts";

const BASE = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
// {"environment":{"type":"project-default"},"model":"claude-sonnet-5-5","projectId":"p1","prompt":"сделай","providerId":"claude-code","title":"t"}
const LITERAL = "fa6b7d61a69c76369ef1588dde89a671c7e53b38cc67406f882c599606aaff8c";

describe("spawnPayloadHash", () => {
  it("равен sha256 канонической строки (литерал)", () => {
    expect(spawnPayloadHash(BASE)).toBe(LITERAL);
  });
  it("порядок ключей и необязательные поля undefined не меняют хэш", () => {
    const shuffled = { title: "t", environment: { type: "project-default" as const }, prompt: "сделай", model: "claude-sonnet-5-5", providerId: "claude-code", projectId: "p1", reasoningLevel: undefined };
    expect(spawnPayloadHash(shuffled)).toBe(LITERAL);
  });
  it("другая модель, другой текст или заданное необязательное поле меняют хэш", () => {
    expect(spawnPayloadHash({ ...BASE, model: "claude-opus-5-5" })).not.toBe(LITERAL);
    expect(spawnPayloadHash({ ...BASE, prompt: "сделай!" })).not.toBe(LITERAL);
    expect(spawnPayloadHash({ ...BASE, reasoningLevel: "high" })).not.toBe(LITERAL);
  });
  it("метаданные запроса в хэш не входят (в них лежит сам хэш)", () => {
    const withMeta = { ...BASE, metadata: { clusterId: "c", dispatchId: "d1", assignmentId: "a", attemptId: "at", epoch: 1, fence: 1, payloadHash: "x" } };
    expect(spawnPayloadHash(withMeta)).toBe(LITERAL);
  });
});
