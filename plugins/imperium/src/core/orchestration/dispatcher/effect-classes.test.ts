// P3D-01: классы эффектов видов намерений и разбор исхода вызова адаптера (ADR-0003 §2). Ожидания — литералы.
import { describe, expect, it } from "vitest";
import { adapterError } from "../../ports/index.ts";
import { INTENT_KINDS, classifyAdapterError, expectedEffectClass } from "./effect-classes.ts";

describe("классы эффектов видов", () => {
  it("таблица видов — литерал", () => {
    expect(INTENT_KINDS).toEqual({
      "thread.spawn": "mutating", "thread.send": "mutating", "node.send": "mutating",
      "thread.stop": "idempotent", "thread.archive": "idempotent", "thread.get": "read",
    });
    expect(expectedEffectClass("thread.spawn")).toBe("mutating");
    expect(expectedEffectClass("thread.stop")).toBe("idempotent");
    expect(expectedEffectClass("что-то.чужое")).toBeUndefined();
    expect(expectedEffectClass("toString")).toBeUndefined();
  });
});

describe("classifyAdapterError", () => {
  it("определённый отказ: AdapterRejected, AdapterUnsupported, любой код с beforeCreation=true", () => {
    expect(classifyAdapterError(adapterError("AdapterRejected", "x"))).toBe("definite");
    expect(classifyAdapterError(adapterError("AdapterUnsupported", "x"))).toBe("definite");
    expect(classifyAdapterError(adapterError("AdapterTimeout", "x", { beforeCreation: true }))).toBe("definite");
  });
  it("неопределённый исход: таймаут, потеря ответа, недоступность без beforeCreation", () => {
    expect(classifyAdapterError(adapterError("AdapterTimeout", "x"))).toBe("indefinite");
    expect(classifyAdapterError(adapterError("AdapterUnknownOutcome", "x"))).toBe("indefinite");
    expect(classifyAdapterError(adapterError("AdapterUnavailable", "x"))).toBe("indefinite");
    expect(classifyAdapterError(adapterError("AdapterUnknownOutcome", "x", { beforeCreation: false }))).toBe("indefinite");
  });
});
