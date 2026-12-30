import { describe, expect, it } from "vitest";
import { ModelPolicySchema, resolveModel, validateModelPolicy } from "./model-policy.ts";
import { NODE_CATALOG } from "./fixtures.ts";

const basePolicy = (over: Record<string, unknown> = {}) => ({
  provider_id: "anthropic",
  model_id: "claude-sonnet-5-5",
  reasoning_level: "medium",
  session_params: {},
  fallbacks: [],
  dev_policy: null,
  ...over,
});

describe("organization: политика модели (C-PRF-1, инвариант 7)", () => {
  it("пустой model_id отклоняется схемой с путём поля", () => {
    const r = ModelPolicySchema.safeParse(basePolicy({ model_id: "" }));
    expect(r.success).toBe(false);
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join("."))).toEqual(["model_id"]);
  });

  it("fallback без подтверждения владельца отклоняется с путём fallbacks.0.confirmed", () => {
    const r = ModelPolicySchema.safeParse(
      basePolicy({ fallbacks: [{ provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true }] }),
    );
    expect(r.success).toBe(false);
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join("."))).toEqual(["fallbacks.0.confirmed"]);
  });

  it("неизвестный уровень reasoning на узле → issue с путём reasoning_level", () => {
    const policy = ModelPolicySchema.parse(basePolicy({ reasoning_level: "extreme" }));
    expect(validateModelPolicy(policy, NODE_CATALOG)).toEqual([
      { path: "reasoning_level", code: "invalid", message: "Уровень reasoning не поддержан узлом." },
    ]);
  });

  it("параметр сессии, который узел не объявил, отклоняется с путём session_params.<ключ>", () => {
    const policy = ModelPolicySchema.parse(basePolicy({ session_params: { top_p: 0.9 } }));
    expect(validateModelPolicy(policy, NODE_CATALOG)).toEqual([
      { path: "session_params.top_p", code: "invalid", message: "Параметр сессии не поддержан узлом." },
    ]);
  });

  it("самовольная смена модели: недоступная sonnet без fallback → model_unavailable, другая модель не подставляется", () => {
    const policy = ModelPolicySchema.parse(basePolicy({ model_id: "claude-sonnet-9-9" }));
    expect(resolveModel(policy, NODE_CATALOG)).toEqual({
      ok: false,
      error: { code: "model_unavailable", message: "Модель «claude-sonnet-9-9» недоступна на узле." },
    });
  });

  it("алиас вне каталога узла → model_unavailable (проверка на целевом узле)", () => {
    const policy = ModelPolicySchema.parse(basePolicy({ model_id: "claude-sonnet-latest" }));
    const r = resolveModel(policy, NODE_CATALOG);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error.code).toBe("model_unavailable");
  });

  it("неподтверждённый fallback не используется, даже если доступен на узле", () => {
    const policy = ModelPolicySchema.parse(
      basePolicy({
        model_id: "claude-sonnet-9-9",
        fallbacks: [{ provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true, confirmed: false }],
      }),
    );
    const r = resolveModel(policy, NODE_CATALOG);
    expect(r.ok ? "" : r.error.code).toBe("model_unavailable");
  });

  it("подтверждённый fallback, доступный на узле, применяется и помечен как fallback", () => {
    const policy = ModelPolicySchema.parse(
      basePolicy({
        model_id: "claude-sonnet-9-9",
        fallbacks: [{ provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true, confirmed: true }],
      }),
    );
    expect(resolveModel(policy, NODE_CATALOG)).toEqual({
      ok: true,
      value: { provider_id: "anthropic", model_id: "claude-haiku-5-5", via: "confirmed_fallback" },
    });
  });

  it("подтверждённый fallback, которого нет на узле, → model_unavailable", () => {
    const policy = ModelPolicySchema.parse(
      basePolicy({
        model_id: "claude-sonnet-9-9",
        fallbacks: [{ provider_id: "anthropic", model_id: "claude-fable-9-9", requires_confirmation: true, confirmed: true }],
      }),
    );
    expect(resolveModel(policy, NODE_CATALOG).ok).toBe(false);
  });

  it("доступная основная модель → via primary, fallback не нужен", () => {
    const policy = ModelPolicySchema.parse(basePolicy());
    expect(resolveModel(policy, NODE_CATALOG)).toEqual({
      ok: true,
      value: { provider_id: "anthropic", model_id: "claude-sonnet-5-5", via: "primary" },
    });
  });
});
