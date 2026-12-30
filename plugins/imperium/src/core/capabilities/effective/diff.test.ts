// P6A-04, проверки (2), (3), (13): применённое, расхождения и их тяжесть.
import { describe, expect, it } from "vitest";
import { buildApplied } from "./assemble.ts";
import { diffOf } from "./diff.ts";
import { preflight } from "./preflight.ts";
import { answer, grant, observed, revision, silent, sources } from "./fixtures.ts";

const rev = revision();
const ready = () => {
  const r = preflight(rev, sources() as never);
  if (!r.ok) throw new Error(r.code);
  return r.requested;
};
const INDEX = { a: "reg-a", b: "reg-b" };
const diff = (over: Record<string, unknown> = {}, requested = ready()) => diffOf(requested, buildApplied(observed(over) as never), INDEX, (observed(over) as { isolation?: never }).isolation);
const row = (entries: ReturnType<typeof diff>, subject: string) => entries.filter((e) => e.subject === subject).map((e) => [e.kind, e.severity]);
const skills = (...ids: string[]) => answer(ids.map((id) => ({ id, name: id, tree_hash: "a".repeat(64) })));

describe("применённое", () => {
  it("(2) модель и список навыков observed, выданное нами own, расход контекста без порта unverified", () => {
    const applied = buildApplied(observed() as never);
    expect([applied.thread.model, applied.visible_skills.confidence, applied.imperium_contributions.confidence, applied.context_usage]).toEqual([
      { source: "threads.get", confidence: "observed", value: "claude-sonnet-5-5" }, "observed", "own", { source: "none", confidence: "unverified", value: null },
    ]);
  });

  it("модель null, молчащие источники → unverified; самоотчёт → model_report", () => {
    const applied = buildApplied(observed({ thread: answer({ model: null, providerId: null }), visible_skills: silent, contributions: silent, model_report: { model: "x" } }) as never);
    expect([applied.thread.model.confidence, applied.visible_skills.confidence, applied.imperium_contributions.confidence, applied.model_report]).toEqual([
      "unverified", "unverified", "unverified", { source: "model", confidence: "model_report", value: { model: "x" } },
    ]);
  });
});

describe("(13) тяжесть — по случаю на строку", () => {
  it("обязательный навык не виден → missing blocking; необязательный → missing warning", () => {
    expect(row(diff({ visible_skills: skills() }), "skill:a")).toEqual([["missing", "blocking"]]);
    expect(row(diff({ visible_skills: skills() }), "skill:b")).toEqual([["missing", "warning"]]);
  });

  it("модель иная → mismatch blocking, в том числе иной провайдер", () => {
    expect(row(diff({ thread: answer({ model: "claude-opus-5-6", providerId: "anthropic" }) }), "model")).toEqual([["mismatch", "blocking"]]);
    expect(row(diff({ thread: answer({ model: "claude-sonnet-5-5", providerId: "other" }) }), "model")).toEqual([["mismatch", "blocking"]]);
  });

  it("модель null → unverified warning", () => {
    expect(row(diff({ thread: answer({ model: null, providerId: "anthropic" }) }), "model")).toEqual([["unverified", "warning"]]);
    expect(row(diff({ thread: silent }), "model")).toEqual([["unverified", "warning"]]);
  });

  it("расход контекста без порта → unverified info", () => {
    expect(row(diff(), "context_usage")).toEqual([["unverified", "info"]]);
  });

  it("чужой видимый навык → extra_ambient warning; фон провайдера → extra_ambient info по каждому", () => {
    const entries = diff({ visible_skills: skills("reg-a", "reg-b", "reg-z"), ambient: answer(["CLAUDE.md", "AGENTS.md"]) });
    expect(row(entries, "skill:reg-z")).toEqual([["extra_ambient", "warning"]]);
    expect(entries.filter((e) => e.kind === "extra_ambient" && e.subject.startsWith("skill:")).map((e) => e.subject)).toEqual(["skill:reg-z"]);
    expect([row(entries, "ambient:CLAUDE.md"), row(entries, "ambient:AGENTS.md")]).toEqual([[["extra_ambient", "info"]], [["extra_ambient", "info"]]]);
  });

  it("фон: пустой список — записей нет; источника нет — одна unverified info", () => {
    const about = (entries: ReturnType<typeof diff>) => entries.filter((e) => e.subject.startsWith("ambient")).map((e) => [e.subject, e.kind, e.severity]);
    expect(about(diff())).toEqual([]);
    expect(about(diff({ ambient: undefined }))).toEqual([["ambient", "unverified", "info"]]);
    expect(about(diff({ ambient: silent }))).toEqual([["ambient", "unverified", "info"]]);
  });

  it("запрошенное без измерения — unverified info: инструкции, среда, пакет контекста", () => {
    const entries = diff();
    expect([row(entries, "instructions"), row(entries, "environment"), row(entries, "context_bundle")]).toEqual([
      [["unverified", "info"]], [["unverified", "info"]], [["unverified", "info"]],
    ]);
  });

  it("способ доставки MCP иной → mismatch warning", () => {
    const other = answer({ tools: ["jira__search"], instructions_hash: "i1", mcp_servers: [], mcp_delivery: "proxy_tools" });
    expect(row(diff({ contributions: other }), "mcp_delivery")).toEqual([["mismatch", "warning"]]);
  });

  it("наш вклад не прочитан — сказано и без выданных разрешений", () => {
    expect(row(diff({ contributions: silent }), "mcp_tools")).toEqual([["unverified", "info"]]);
  });

  it("список навыков не прочитан → unverified: обязательный warning, необязательный info; missing не заявляется", () => {
    const entries = diff({ visible_skills: silent });
    expect([row(entries, "skill:a"), row(entries, "skill:b")]).toEqual([[["unverified", "warning"]], [["unverified", "info"]]]);
  });

  it("видимый с другим хэшем → mismatch warning", () => {
    const entries = diff({ visible_skills: answer([{ id: "reg-a", name: "a", tree_hash: "b".repeat(64) }, { id: "reg-b", name: "b", tree_hash: "a".repeat(64) }]) });
    expect([row(entries, "skill:a"), row(entries, "skill:b")]).toEqual([[["mismatch", "warning"]], []]);
  });

  it("разрешение инструмента: не выдано → missing blocking; выдано лишнее → extra_ambient warning; неизвестно → unverified warning", () => {
    const none = diff({ contributions: answer({ tools: ["jira__delete"], instructions_hash: "i", mcp_servers: [], mcp_delivery: "native_gateway" }) });
    expect([row(none, "mcp_tool:jira__search"), row(none, "mcp_tool:jira__delete")]).toEqual([[["missing", "blocking"]], [["extra_ambient", "warning"]]]);
    expect(row(diff({ contributions: silent }), "mcp_tool:jira__search")).toEqual([["unverified", "warning"]]);
  });

  it("разрешение deny не ожидается среди выданных, а выданное по нему — лишнее", () => {
    const r = preflight(rev, sources({ mcp: answer({ delivery: "native_gateway", grants: [grant({ mode: "deny" })] }) }) as never);
    if (!r.ok) throw new Error(r.code);
    expect(row(diff({}, r.requested), "mcp_tool:jira__search")).toEqual([["extra_ambient", "warning"]]);
  });

  it("требуется enforced: без доказательства unverified warning, опровергнуто — mismatch warning", () => {
    const enforced = { ...ready(), enforcement_required: "enforced" as const };
    expect(row(diff({}, enforced), "enforcement")).toEqual([["unverified", "warning"]]);
    expect(row(diff({ isolation: answer({ enforced: false, evidence_ref: null }) }, enforced), "enforcement")).toEqual([["mismatch", "warning"]]);
    expect(row(diff({ isolation: answer({ enforced: true, evidence_ref: "probe" }) }, enforced), "enforcement")).toEqual([]);
    expect(row(diff(), "enforcement")).toEqual([]);
  });

  it("виден, но дерево не прочитано → unverified: обязательный warning, необязательный info", () => {
    const entries = diff({ visible_skills: answer([{ id: "reg-a", name: "a" }, { id: "reg-b", name: "b" }]) });
    expect([row(entries, "skill:a"), row(entries, "skill:b")]).toEqual([[["unverified", "warning"]], [["unverified", "info"]]]);
  });

  it("чужой навык с тем же именем за выданный не сходит", () => {
    const entries = diff({ visible_skills: answer([{ id: "reg-z", name: "навык-a", tree_hash: "a".repeat(64) }]) });
    expect([row(entries, "skill:a"), row(entries, "skill:reg-z")]).toEqual([[["missing", "blocking"]], [["extra_ambient", "warning"]]]);
  });

  it("пустые разрешения MCP: способ доставки не сверяется", () => {
    const r = preflight(revision({ mcp: { grants: [] }, "delivery.mcp": "native_gateway" }), sources({ mcp: answer({ delivery: "proxy_tools", grants: [] }) }) as never);
    if (!r.ok) throw new Error(r.code);
    const other = answer({ tools: [], instructions_hash: "i", mcp_servers: [], mcp_delivery: "proxy_tools" });
    expect(row(diff({ contributions: other }, r.requested), "mcp_delivery")).toEqual([]);
  });

  it("порядок — по subject, затем по kind; значений вне трёх тяжестей нет", () => {
    const entries = diff({ visible_skills: skills("reg-z", "reg-y"), ambient: answer(["b", "a"]) });
    expect(entries.map((e) => e.subject)).toEqual([...entries.map((e) => e.subject)].sort());
    expect(entries.every((e) => ["blocking", "warning", "info"].includes(e.severity))).toBe(true);
    expect(entries.every((e) => e.detail.length > 0)).toBe(true);
  });
});
