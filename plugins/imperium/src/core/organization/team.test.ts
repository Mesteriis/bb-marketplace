import { describe, expect, it } from "vitest";
import { canWorkInProject, checkIndependentAcceptor, knowledgeAccess, membershipsOf } from "./team.ts";
import { NODE_CATALOG, validRevisionRaw } from "./fixtures.ts";
import { validateDraft } from "./revision.ts";
import type { AgentProfileRevision } from "./revision.ts";

const revisionWith = (over: (raw: Record<string, unknown>) => void): AgentProfileRevision => {
  const raw = validRevisionRaw();
  over(raw);
  const v = validateDraft(raw, NODE_CATALOG);
  if (!v.ok) throw new Error(`fixture invalid: ${JSON.stringify(v.error.issues)}`);
  return v.value;
};

const TWO_PROJECTS = (raw: Record<string, unknown>) => {
  (raw.role as Record<string, unknown>).project_scope = { mode: "listed", project_ids: ["proj-a", "proj-b"] };
  raw.knowledge = { ...(raw.knowledge as object), scopes: [{ kind: "project", ref: "proj-a" }] };
};

describe("organization: команды и принадлежность (TeamMembership, R07)", () => {
  const memberships = [
    { id: "m1", profile_id: "prof-01", team_id: "team-a", role_in_team: "reviewer", project_limits: ["proj-a"], since: "2026-12-01" },
    { id: "m2", profile_id: "prof-01", team_id: "team-b", role_in_team: "reviewer", project_limits: ["proj-b"], since: "2026-12-02" },
    { id: "m3", profile_id: "prof-02", team_id: "team-a", role_in_team: "coordinator", project_limits: [], since: "2026-12-03" },
  ];

  it("один специалист состоит в двух командах (и двух проектах); состав других не смешивается", () => {
    expect(membershipsOf("prof-01", memberships).map((m) => m.team_id)).toEqual(["team-a", "team-b"]);
    expect(membershipsOf("prof-02", memberships).map((m) => m.team_id)).toEqual(["team-a"]);
    expect(membershipsOf("prof-99", memberships)).toEqual([]);
  });

  it("работа в проекте из списка разрешена, в проекте вне списка → OutOfScope", () => {
    const rev = revisionWith(TWO_PROJECTS);
    expect(canWorkInProject(rev, "proj-b").ok).toBe(true);
    const r = canWorkInProject(rev, "proj-c");
    expect(r.ok ? "" : r.error.code).toBe("OutOfScope");
  });

  it("режим all — работа в любом проекте", () => {
    const rev = revisionWith((raw) => {
      (raw.role as Record<string, unknown>).project_scope = { mode: "all" };
    });
    expect(canWorkInProject(rev, "proj-z").ok).toBe(true);
  });
});

describe("organization: приватные знания проекта не переходят между проектами (R07, schema §5)", () => {
  it("знание проекта A читается в проекте A", () => {
    const rev = revisionWith(TWO_PROJECTS);
    expect(knowledgeAccess(rev, "proj-a", { kind: "project", ref: "proj-a" }).ok).toBe(true);
  });

  it("знание проекта A в контексте проекта B → OutOfScope (проверка scope)", () => {
    const rev = revisionWith(TWO_PROJECTS);
    const r = knowledgeAccess(rev, "proj-b", { kind: "project", ref: "proj-a" });
    expect(r.ok ? "" : r.error.code).toBe("OutOfScope");
  });

  it("знание проекта, не привязанное к профилю, → OutOfScope даже в своём проекте", () => {
    const rev = revisionWith(TWO_PROJECTS);
    const r = knowledgeAccess(rev, "proj-b", { kind: "project", ref: "proj-b" });
    expect(r.ok ? "" : r.error.code).toBe("OutOfScope");
  });

  it("история другого проекта не входит в разрешённый список знаний", () => {
    const rev = revisionWith(TWO_PROJECTS);
    const r = knowledgeAccess(rev, "proj-b", { kind: "history", ref: "proj-a" });
    expect(r.ok ? "" : r.error.code).toBe("OutOfScope");
  });
});

describe("organization: независимость приёмки (R27-18)", () => {
  it("приёмщик с тем же identity, что автор, отклоняется: not_independent", () => {
    const r = checkIndependentAcceptor({ kind: "agent", id: "agent-7" }, { kind: "agent", id: "agent-7" });
    expect(r.ok ? "" : r.error.code).toBe("not_independent");
  });

  it("приёмщик с другим identity получает флаг independent_of_author", () => {
    const r = checkIndependentAcceptor({ kind: "agent", id: "agent-7" }, { kind: "agent", id: "agent-8" });
    expect(r.ok && r.value).toEqual({ independent_of_author: true });
  });

  it("совпадение id при другом виде субъекта — не то же identity", () => {
    const r = checkIndependentAcceptor({ kind: "agent", id: "x" }, { kind: "user", id: "x" });
    expect(r.ok && r.value.independent_of_author).toBe(true);
  });
});
