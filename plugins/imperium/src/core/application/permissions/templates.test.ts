// P3B-02: шаблоны ведомств (`permissions.md` §3) и рост прав ревизии профиля (§5, ADR-0006 §5).
import { describe, expect, it } from "vitest";
import { DEPARTMENTS, DEPARTMENT_TEMPLATES, seedRoleLayerFromTemplate } from "./templates.ts";
import { effectiveRight, type PermissionLayers, type PermissionSubject } from "./effective.ts";
import { isPermissionAction } from "./vocab.ts";

const open = { allow: "all" as const };
const agent = (): PermissionSubject => ({ kind: "agent", id: "a", assurance: "A1attested", invariantClass: "ordinary", profileId: "p", attemptId: "t" });
const withRole = (d: (typeof DEPARTMENTS)[number]): PermissionLayers => ({ organization: open, project: open, role: seedRoleLayerFromTemplate(d), task: open, platform: open });

describe("шаблоны ведомств", () => {
  it("восемь ведомств по §3", () => {
    expect([...DEPARTMENTS]).toEqual(["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum"]);
  });
  it("все действия шаблонов — из словаря, база и запреты не пересекаются", () => {
    for (const d of DEPARTMENTS) {
      const t = DEPARTMENT_TEMPLATES[d];
      for (const a of [...t.base, ...t.denied]) expect(isPermissionAction(a), `${d}:${a}`).toBe(true);
      expect(t.base.filter((a) => t.denied.includes(a)), d).toEqual([]);
    }
  });
  it("явные запреты §3 перечислены", () => {
    expect(DEPARTMENT_TEMPLATES.hq.denied).toEqual(["release.publish", "credential.connect", "grant.expand"]);
    expect(DEPARTMENT_TEMPLATES.mechanicus.denied).toEqual(["acceptance.record", "criteria.modify"]);
    expect(DEPARTMENT_TEMPLATES.inquisition.denied).toEqual(["workspace.write", "change.decide"]);
    expect(DEPARTMENT_TEMPLATES.commissariat.denied).toEqual(["criteria.modify", "criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"]);
    expect(DEPARTMENT_TEMPLATES.munitorum.denied).toEqual(["budget.raise", "release.publish"]);
    expect(DEPARTMENT_TEMPLATES.administratum.denied).toEqual(["workspace.write", "criteria.modify", "command.run"]);
    expect(DEPARTMENT_TEMPLATES.free_traders.denied).toEqual(["workspace.write", "task.assign"]);
  });
  it("(7) права Ассасинорум не содержат root, secret.read, audit.disable, acceptance.self", () => {
    const t = DEPARTMENT_TEMPLATES.assassinorum;
    for (const bad of ["root", "secret.read", "audit.disable", "acceptance.self"]) expect((t.base as readonly string[]).includes(bad), bad).toBe(false);
    expect(t.denied).toContain("secret.read");
    expect(t.invariantClass).toBe("assassinorum");
  });
  it("Аналитик (администратум): workspace.write отклонён слоем роли, task.create разрешён (A32)", () => {
    expect(effectiveRight(agent(), "workspace.write", {}, 1, withRole("administratum"))).toEqual({ allowed: false, code: "explicit_deny", layer: "role" });
    expect(effectiveRight(agent(), "task.create", {}, 1, withRole("administratum")).allowed).toBe(true);
  });
  it("механик пишет в рабочий каталог, но не принимает работу", () => {
    expect(effectiveRight(agent(), "workspace.write", {}, 1, withRole("mechanicus")).allowed).toBe(true);
    expect(effectiveRight(agent(), "acceptance.record", {}, 1, withRole("mechanicus"), { resultAuthors: [] })).toEqual({ allowed: false, code: "explicit_deny", layer: "role" });
  });
});
// Рост прав ревизии профиля (T240 R-09): review1.test.ts.
