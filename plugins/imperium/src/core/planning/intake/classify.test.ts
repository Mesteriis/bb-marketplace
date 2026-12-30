// P5-02, проверка (6): закрытая таблица вердиктов (D539), по случаю на строку.
import { describe, expect, it } from "vitest";
import { classify, type VerdictSource } from "./classify.ts";

const channel = (via: string, actorKind: string, ownerProof = false) => ({ via, actorKind, ownerProof }) as VerdictSource;
const owner = channel("ui", "user", true);
const panel = channel("ui", "user");
const agent = channel("tool", "agent");
const decision: VerdictSource = { changeDecision: true };

const plain = { kind: "discussion", state: "received" };
const refused = { kind: "discussion", state: "received", refused: "verdict_refused" };

describe("classify", () => {
  it("строка 1: без вердикта — discussion, received, отказа нет", () => expect(classify()).toStrictEqual(plain));

  it("строка 2: неизвестное значение — verdict_invalid", () => {
    expect(classify({ value: "order", source: owner })).toStrictEqual({ ...plain, refused: "verdict_invalid" });
  });

  it.each([["владелец в панели", owner], ["владелец инструментом", channel("tool", "agent", true)], ["change.decide", decision]])(
    "строка 3: directive, источник — %s", (_name, source) => {
      expect(classify({ value: "directive", source })).toStrictEqual({ kind: "directive", state: "received" });
    });

  it.each([["агент", agent], ["панель без доказательства", panel], ["cli с доказательством", channel("cli", "user", true)]])(
    "строка 4: directive, источник — %s: отказ вердикта", (_name, source) => {
      expect(classify({ value: "directive", source })).toStrictEqual(refused);
    });

  it.each([["панель", panel], ["инструмент агента", agent], ["владелец", owner], ["change.decide", decision]])(
    "строка 5: источник — %s", (_name, source) => {
      expect(classify({ value: "proposal", source })).toStrictEqual({ kind: "proposal", state: "received" });
      expect(classify({ value: "unclear", source })).toStrictEqual({ kind: "discussion", state: "clarifying" });
    });

  it.each([["false", false], ["0", 0], ["строка true", "true"], ["null", null], ["отсутствует", undefined]])(
    "changeDecision = %s решением не считается", (_name, changeDecision) => {
      const source = { ...channel("cli", "user"), ...(changeDecision === undefined ? {} : { changeDecision }) } as VerdictSource;
      expect(classify({ value: "directive", source })).toStrictEqual(refused);
      expect(classify({ value: "proposal", source })).toStrictEqual(refused);
      const bare = (changeDecision === undefined ? {} : { changeDecision }) as VerdictSource;
      expect(classify({ value: "directive", source: bare })).toStrictEqual(refused);
    });

  it("ownerProof — только логическое true", () => {
    const source = { via: "ui", actorKind: "user", ownerProof: "true" } as unknown as VerdictSource;
    expect(classify({ value: "directive", source })).toStrictEqual(refused);
  });

  it.each([
    ["cli", channel("cli", "user")], ["scheduler", channel("scheduler", "automation")],
    ["federation", channel("federation", "peer_node")], ["tool от пользователя", channel("tool", "user")],
    ["ui от агента", channel("ui", "agent")],
  ])("строка 6: источник — %s: отказ вердикта", (_name, source) => {
    expect(classify({ value: "proposal", source })).toStrictEqual(refused);
    expect(classify({ value: "unclear", source })).toStrictEqual(refused);
  });
});
