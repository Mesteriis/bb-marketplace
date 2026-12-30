// P6A-04: снимок — неизменяемое значение из запрошенного, применённого и расхождений.
import { describe, expect, it } from "vitest";
import { buildSnapshot, changeActiveExecution } from "./assemble.ts";
import { configHash } from "./hash.ts";
import { preflight } from "./preflight.ts";
import { HEADER, answer, observed, revision, sources } from "./fixtures.ts";

const requested = () => {
  const r = preflight(revision(), sources() as never);
  if (!r.ok) throw new Error(r.code);
  return r.requested;
};
const INDEX = { a: "reg-a", b: "reg-b" };
const snapshot = () => buildSnapshot({ header: HEADER, requested: requested(), observed: observed() as never, registrations: INDEX });

describe("снимок", () => {
  it("поля ADR-0010 §1: заголовок, requested, applied, diff, enforcement, config_hash", () => {
    const s = snapshot();
    expect(Object.keys(s).sort()).toEqual([
      "adapter_version", "applied", "attempt_id", "config_hash", "diff", "enforcement", "host_id", "id", "node_id", "profile_revision_id",
      "requested", "sdk_version", "taken_at",
    ]);
    expect(s).toMatchObject(HEADER);
    expect(s.config_hash).toBe(configHash(s.requested, s.applied));
    expect(s.enforcement).toEqual({ level: "advisory", evidence_ref: null });
  });

  it("заморожен вглубь: ни заголовок, ни навыки, ни расхождения не правятся", () => {
    const s = snapshot();
    expect([s, s.requested.skills, s.diff, s.applied.thread.model].every(Object.isFrozen)).toBe(true);
    expect(() => (s.requested.permissions as string[]).push("root")).toThrow(TypeError);
  });

  it("списки применённого упорядочены, в каком бы порядке ни пришли", () => {
    const shuffled = observed({
      visible_skills: answer([{ id: "reg-b", name: "b" }, { id: "reg-a", name: "a" }]),
      contributions: answer({ tools: ["y__t", "x__t"], instructions_hash: "i1", mcp_servers: ["s2", "s1"], mcp_delivery: "native_gateway" }),
      ambient: answer(["b.md", "a.md"]),
    });
    const { applied } = buildSnapshot({ header: HEADER, requested: requested(), observed: shuffled as never, registrations: INDEX });
    expect(applied.visible_skills.value?.map((s) => s.id)).toEqual(["reg-a", "reg-b"]);
    expect(applied.imperium_contributions.value).toMatchObject({ tools: ["x__t", "y__t"], mcp_servers: ["s1", "s2"] });
    expect(applied.ambient.value).toEqual(["a.md", "b.md"]);
  });

  it("(11) наблюдение ни одного права не добавляет", () => {
    expect(snapshot().requested.permissions).toEqual(["result.report", "review.verify"]);
  });
});

describe("R27-27: изменение активного исполнения", () => {
  it("применится со следующей сессии: перенастроек нет", () => {
    expect(changeActiveExecution()).toEqual({ applies: "next_session", reconfigured: 0 });
  });
});
