// P6A-04, проверка (10): сквозной путь «порты → preflight → тред → снимок → хранилище» на настоящей схеме.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHostSources, readThreadFacts } from "../src/adapters/bb/effective-config.ts";
import { buildSnapshot } from "../src/core/capabilities/effective/assemble.ts";
import { DEBUG_TREE, HEADER, answer, grant, hostPorts, revision } from "../src/core/capabilities/effective/fixtures.ts";
import { preflight } from "../src/core/capabilities/effective/preflight.ts";
import { recordSnapshot } from "../src/core/capabilities/effective/store.ts";
import { binding } from "../src/core/capabilities/skills/fixtures.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const count = (table: string) => st.port.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n;
/** 150 привязок организации; профиль выбирает две из них. */
const BINDINGS = Array.from({ length: 150 }, (_, i) => binding(`s${String(i).padStart(3, "0")}`, { tree_hash: DEBUG_TREE, mode: i === 7 ? "mandatory" : "on_request" }));

async function launch(skills: string[], visible: string[], calls: string[] = [], id = "cfg-1") {
  const rev = revision({ skills });
  const host = await readHostSources(hostPorts(visible, {}, calls), { providerId: "anthropic", hostId: "h1" });
  const result = preflight(rev, {
    ...host, bindings: answer(BINDINGS), mcp: answer({ delivery: "native_gateway", grants: [grant()] }), launch: answer({ allowed: true }),
    actions: answer([{ action: "result.report", allowed: true }, { action: "review.verify", allowed: true }]),
    bundle: answer({ available: true, hash: "bundle-1" }), capacity: answer(true),
  });
  if (!result.ok) return result;
  const facts = await readThreadFacts(hostPorts(visible, {}, calls), "th-1");
  const snapshot = buildSnapshot({
    header: { ...HEADER, id }, requested: result.requested, registrations: result.registrations,
    observed: { ...facts, contributions: answer({ tools: ["jira__search"], instructions_hash: "i1", mcp_servers: [], mcp_delivery: "native_gateway" }), ambient: answer([]) },
  });
  const written = uow.run((tx) => recordSnapshot(tx, { eventId: `ev-${id}`, originNodeId: "n1", sourceTs: 1, receivedTs: 1, correlationId: "cr", actor: { kind: "identity", id: "executor" } }, snapshot));
  expect(written.ok).toBe(true);
  return { ok: true as const, snapshot };
}

describe("сквозной снимок", () => {
  it("(10) из 150 выбраны два, на хосте виден чужой → два в requested.skills и одно extra_ambient", async () => {
    const r = await launch(["s007", "s099"], ["s007", "s099", "foreign"]);
    if (!r.ok) throw new Error(r.code);
    expect(r.snapshot.requested.skills.map((s) => s.binding_id)).toEqual(["s007", "s099"]);
    expect(r.snapshot.diff.filter((d) => d.kind === "extra_ambient").map((d) => [d.subject, d.severity])).toEqual([["skill:reg-foreign", "warning"]]);
    expect(r.snapshot.diff.filter((d) => d.kind === "missing" || d.kind === "mismatch")).toEqual([]);
    expect([count("effective_agent_config"), count("event"), count("execution_attempt")]).toEqual([1, 1, 0]);
  });

  it("(10) обязательный навык после старта не виден → missing blocking", async () => {
    const rev = revision({ skills: ["s007"] });
    const host = await readHostSources(hostPorts(["s007"]), { providerId: "anthropic", hostId: "h1" });
    const result = preflight(rev, {
      ...host, bindings: answer(BINDINGS), mcp: answer({ delivery: "native_gateway", grants: [grant()] }), launch: answer({ allowed: true }),
      actions: answer([{ action: "result.report", allowed: true }, { action: "review.verify", allowed: true }]),
      bundle: answer({ available: true, hash: "bundle-1" }), capacity: answer(true),
    });
    if (!result.ok) throw new Error(result.code);
    const facts = await readThreadFacts(hostPorts([]), "th-1");
    const snapshot = buildSnapshot({ header: HEADER, requested: result.requested, registrations: result.registrations, observed: facts });
    expect(snapshot.diff.filter((d) => d.subject === "skill:s007").map((d) => [d.kind, d.severity])).toEqual([["missing", "blocking"]]);
  });

  it("(8, 10) два профиля на одном хосте — разные наборы, записей в нативные пути 0", async () => {
    const calls: string[] = [];
    const first = await launch(["s001"], ["s001", "s002"], calls);
    const second = await launch(["s002"], ["s001", "s002"], calls, "cfg-2");
    expect([first.ok && first.snapshot.requested.skills.map((s) => s.binding_id), second.ok && second.snapshot.requested.skills.map((s) => s.binding_id)])
      .toEqual([["s001"], ["s002"]]);
    expect(calls.filter((name) => !/^(list|get|check)/.test(name))).toEqual([]);
  });

  it("(9) отказ preflight — строк снимка, событий и попыток 0", async () => {
    expect(await launch(["s007"], [])).toMatchObject({ ok: false, code: "SkillMissing", binding_id: "s007" });
    expect([count("effective_agent_config"), count("event"), count("execution_attempt")]).toEqual([0, 0, 0]);
  });
});
