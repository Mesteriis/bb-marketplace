// P3B-03: уровни уверенности. Ожидания — литералы из ADR-0011 §1а, §2.2 и permissions.md §5.
import { describe, expect, it } from "vitest";
import { approvalLevel, providerAssurance, requiredAssurance, transportAssurance } from "./levels.ts";

describe("requiredAssurance — минимальный уровень действия (permissions.md §5)", () => {
  it.each([
    ["task.view", "A0"], ["comment.add", "A0"], ["change.create", "A0"], ["task.pause", "A0"], ["request_stop", "A0"],
    ["result.report", "A1claimed"],
    ["task.update", "A1attested"], ["task.resume", "A1attested"], ["profile.publish", "A1attested"],
    ["review.verify", "A1attested"], ["acceptance.record", "A1attested"],
    ["owner.rotate", "A2"], ["owner.recover.request", "A0"], ["owner.recover.apply", "A0"],
    ["change.decide", "A2"], ["criteria.modify", "A2"], ["release.publish", "A2"], ["grant.expand", "A2"], ["node.admit", "A2"],
  ] as const)("%s → %s", (action, level) => {
    expect(requiredAssurance(action)).toBe(level);
  });
});

describe("уровень субъекта по транспорту (ADR-0011 §2.2, §1а)", () => {
  it("CLI всегда A0, даже при заявленном треде", () => {
    expect(transportAssurance({ via: "cli", provider: "claude-code" })).toBe("A0");
  });
  it("UI без доказательства — A0: A2 выдаёт только verifyOwnerProof", () => {
    expect(transportAssurance({ via: "ui" })).toBe("A0");
  });
  it.each(["claude-code", "codex"])("tool: %s → attested", (provider) => {
    expect(transportAssurance({ via: "tool", provider })).toBe("A1attested");
  });
  it.each(["acp-gemini", "acp-x", "acp-codex-acp", "pi", "unknown", ""])("tool: провайдер %j → claimed (негативный: attested невозможен)", (p) => {
    expect(providerAssurance(p)).toBe("A1claimed");
    expect(transportAssurance({ via: "tool", provider: p })).toBe("A1claimed");
  });
  it("tool без провайдера → claimed; scheduler → internal", () => {
    expect(transportAssurance({ via: "tool" })).toBe("A1claimed");
    expect(transportAssurance({ via: "scheduler" })).toBe("internal");
  });
  it("federation без проверенного сертификата — A0 (A3 выдаёт ingress, ADR-0008)", () => {
    expect(transportAssurance({ via: "federation" })).toBe("A0");
  });
});

describe("уровень подтверждения владельца по среде (ADR-0011 §0, D12)", () => {
  it("П → advisory, Г → owner_secret", () => {
    expect(approvalLevel("P")).toBe("advisory");
    expect(approvalLevel("G")).toBe("owner_secret");
  });
});
