import { describe, expect, it } from "vitest";
import { ALL_KEYS, mergeKeyAreas } from "./keys.ts";
import { AREAS } from "./index.ts";

// Literal lists of data-schema.md §0b.1 — copied by hand, never computed from the code under test.
const SPACES: Record<string, readonly string[]> = {
  "status.phase": ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"],
  "status.availability": ["runnable", "blocked", "waiting_decision", "needs_context", "paused", "unknown"],
  "status.execution": [
    "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped",
    "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded",
  ],
  "status.blockReason": [
    "dependency_open", "decision_pending", "context_missing", "no_executor", "node_unreachable",
    "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
    "auth_expired", "budget_exceeded", "paused_by_owner", "paused_unverified", "unknown_attempt_state",
    "acceptance_pending", "controller_unavailable", "policy_denied", "config_violation",
    "enforcement_unavailable", "node_quarantined", "approval_required", "write_scope_conflict", "safe_mode",
  ],
  "status.evidenceLevel": ["claimed", "found_in_code", "verified_by_run", "unverified"],
  "status.evidenceResult": ["pass", "fail", "not_run", "blocked", "inconclusive"],
  "status.eventConfidence": ["observed", "reported", "reconciled", "inferred", "coalesced"],
};

// Hand-copied from src/core/i18n/keys/ui-shell.ts (P4-01), not read from it.
const UI_SHELL_LITERAL = [
  "shell.title", "shell.region.projects", "shell.region.board", "shell.region.right",
  "shell.collapse.projects", "shell.expand.projects", "shell.collapse.right", "shell.expand.right",
  "shell.refresh", "shell.refresh.busy", "shell.refresh.failed", "shell.regions.hint", "shell.section.board", "shell.section.agents", "shell.section.diagnostics", "shell.sections.label", "shell.strip.projects", "shell.strip.right",
  "shell.unconnected", "shell.empty.projects", "shell.empty.board", "shell.empty.right",
  "shell.empty.unconfirmed", "shell.error.load", "shell.error.details", "shell.right.limited",
  "shell.conn.label", "shell.conn.live", "shell.conn.stale", "shell.conn.lost",
  "shell.conn.lost.banner", "shell.conn.lost.banner.unconfirmed", "shell.view.unsaved", "shell.view.unsaved.short",
  "shell.areas.switch",
];

describe("core key catalogue", () => {
  it("owns exactly the areas common, status, ui-shell, application, blocked, backup, federation, orchestration, ui-projects, ui-right, ui-owner, ui-campaigns, ui-s1, ui-roster and ui-diagnostics", () => {
    expect(Object.keys(AREAS)).toEqual(["common", "status", "ui-shell", "application", "blocked", "backup", "federation", "orchestration", "ui-projects", "ui-right", "ui-owner", "ui-campaigns", "ui-s1", "ui-roster", "ui-diagnostics"]);
  });
  it("area sizes: one literal per area; adding a key or an area means editing that area's literal", () => {
    expect(AREAS.common.length).toBe(12);
    // status: 65 dictionary keys + 6 R06 labels + 3 service labels.
    expect(AREAS.status.length).toBe(8 + 6 + 13 + 24 + 4 + 5 + 5 + 9);
    expect(AREAS.status.length).toBe(74);
    expect(AREAS["ui-shell"].length).toBe(35);
    expect(AREAS.application.length).toBe(248);
    expect(AREAS.blocked.length).toBe(17);
    expect(AREAS.backup.length).toBe(47);
    expect(AREAS.federation.length).toBe(24);
    expect(AREAS.orchestration.length).toBe(12);
    expect(AREAS["ui-projects"].length).toBe(221);
    expect(AREAS["ui-right"].length).toBe(201);
    expect(AREAS["ui-owner"].length).toBe(17);
    expect(AREAS["ui-campaigns"].length).toBe(19);
    expect(AREAS["ui-s1"].length).toBe(259);
    expect(AREAS["ui-roster"].length).toBe(328);
    expect(AREAS["ui-diagnostics"].length).toBe(103);
    expect(ALL_KEYS.length).toBe(AREAS.common.length + AREAS.status.length + AREAS["ui-shell"].length + AREAS.application.length + AREAS.blocked.length + AREAS.backup.length + AREAS.federation.length + AREAS.orchestration.length + AREAS["ui-projects"].length + AREAS["ui-right"].length + AREAS["ui-owner"].length + AREAS["ui-campaigns"].length + AREAS["ui-s1"].length + AREAS["ui-roster"].length + AREAS["ui-diagnostics"].length);
    expect(new Set(ALL_KEYS).size).toBe(ALL_KEYS.length);
  });
  it("ui-shell keys equal the literal list of the P4-01 area file", () => {
    expect([...AREAS["ui-shell"]]).toEqual(UI_SHELL_LITERAL);
  });
  it("the closed list is the union of the areas", () => {
    expect([...ALL_KEYS].sort()).toEqual([...AREAS.common, ...AREAS.status, ...AREAS["ui-shell"], ...AREAS.application, ...AREAS.blocked, ...AREAS.backup, ...AREAS.federation, ...AREAS.orchestration, ...AREAS["ui-projects"], ...AREAS["ui-right"], ...AREAS["ui-owner"], ...AREAS["ui-campaigns"], ...AREAS["ui-s1"], ...AREAS["ui-roster"], ...AREAS["ui-diagnostics"]].sort());
  });
  it.each(Object.entries(SPACES))("%s has a key for every value of §0b.1 and nothing else", (space, values) => {
    const have = ALL_KEYS.filter((k) => k.startsWith(`${space}.`)).sort();
    expect(have).toEqual(values.map((v) => `${space}.${v}`).sort());
  });
  it("service and R06 labels exist", () => {
    for (const l of ["running", "waiting_decision", "blocked", "needs_context", "review_missing", "ready_for_acceptance", "unknown", "lost", "paused"]) {
      expect(ALL_KEYS).toContain(`status.label.${l}`);
    }
  });
  it("rejects a key present in two areas, naming it", () => {
    expect(() => mergeKeyAreas({ a: ["x.one", "x.two"], b: ["x.two"] })).toThrow(/x\.two/);
  });
  it("accepts disjoint areas", () => {
    expect(mergeKeyAreas({ a: ["x.one"], b: ["x.two"] })).toEqual(["x.one", "x.two"]);
  });
});
