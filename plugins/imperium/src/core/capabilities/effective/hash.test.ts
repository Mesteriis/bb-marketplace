// P6A-04, проверка (4): config_hash не зависит от порядка ключей и поступления, меняется с содержимым.
import { describe, expect, it } from "vitest";
import { buildApplied } from "./assemble.ts";
import { configHash } from "./hash.ts";
import { preflight } from "./preflight.ts";
import { answer, bindings, observed, revision, sources } from "./fixtures.ts";

const requested = (over: Record<string, unknown> = {}) => {
  const r = preflight(revision(), sources(over) as never);
  if (!r.ok) throw new Error(r.code);
  return r.requested;
};
const applied = (over: Record<string, unknown> = {}) => buildApplied(observed(over) as never);
const reversed = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).reverse()) as T;

describe("config_hash", () => {
  const base = configHash(requested(), applied());

  it("64 hex; порядок ключей и порядок поступления записей его не меняют", () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(configHash(reversed(requested()), reversed(applied()))).toBe(base);
    expect(configHash(requested({ bindings: answer(bindings().reverse()) }), applied({
      visible_skills: answer([{ id: "reg-b", name: "навык-b", tree_hash: "a".repeat(64) }, { id: "reg-a", name: "навык-a", tree_hash: "a".repeat(64) }]),
    }))).toBe(base);
  });

  it("изменённый хэш одного навыка меняет config_hash", () => {
    const changed = structuredClone(requested());
    (changed.skills[0] as { tree_hash: string }).tree_hash = "b".repeat(64);
    expect(configHash(changed, applied())).not.toBe(base);
  });

  it.each([
    ["модель треда", { thread: answer({ model: "claude-opus-5-6", providerId: "anthropic" }) }],
    ["видимый навык", { visible_skills: answer([{ id: "reg-a", name: "навык-a" }]) }],
    ["провайдер треда", { thread: answer({ model: "claude-sonnet-5-5", providerId: "other" }) }],
    ["выданный инструмент", { contributions: answer({ tools: [], instructions_hash: "i1", mcp_servers: ["imperium"], mcp_delivery: "native_gateway" }) }],
  ])("применённое: %s меняет хэш", (_name, over) => {
    expect(configHash(requested(), applied(over))).not.toBe(base);
  });

  it("изменчивое наблюдение вне stable хэш не меняет: расход контекста, самоотчёт, фон", () => {
    expect(configHash(requested(), applied({ model_report: { model: "x" }, ambient: answer(["CLAUDE.md"]), context_usage: answer({ used_tokens: 5 }) }))).toBe(base);
    const timed = answer({ tools: ["jira__search"], instructions_hash: "i1", mcp_servers: ["imperium"], mcp_delivery: "native_gateway", latency_ms: 7 });
    expect(configHash(requested(), applied({ contributions: timed }))).toBe(base);
  });
});

describe("config_hash и разрешённые команды (D746)", () => {
  const hashOf = (commands: string[]) => {
    const r = preflight(revision({ "execution.commands": commands }), sources() as never);
    if (!r.ok) throw new Error(r.code);
    return configHash(r.requested, applied());
  };

  it("(21) правка одной команды меняет хэш", () => {
    expect(hashOf(["npm test"])).not.toBe(hashOf(["npm run build"]));
    expect(hashOf([])).not.toBe(hashOf(["npm test"]));
  });

  it("(22) тот же набор в другом порядке и с повтором — хэш тот же", () => {
    expect(hashOf(["b", "a", "b"])).toBe(hashOf(["a", "b"]));
  });
});
