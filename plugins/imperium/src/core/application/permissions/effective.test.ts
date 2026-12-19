// P3B-02: вычисление эффективного права. Проверки карточки (1)–(5), (8), (10); значения — литералы из `permissions.md`.
import { describe, expect, it } from "vitest";
import { LAYER_NAMES, effectiveRight, type PermissionLayers, type PermissionSubject, type RightEntry } from "./effective.ts";
import type { PermissionAction } from "./vocab.ts";

const open = { allow: "all" as const };
const layersWith = (over: Partial<Record<(typeof LAYER_NAMES)[number], { allow: readonly RightEntry[] | "all"; deny?: readonly RightEntry[] }>> = {}): PermissionLayers => ({
  organization: open, project: open, role: open, task: open, platform: open, ...over,
});
const grant = (...actions: PermissionAction[]): RightEntry[] => actions.map((action) => ({ action }));
const U2: PermissionSubject = { kind: "user", id: "owner", assurance: "A2", invariantClass: "ordinary" };
const AGENT: PermissionSubject = { kind: "agent", id: "a1", assurance: "A1attested", invariantClass: "ordinary", profileId: "p1", attemptId: "t1" };
const NOW = 10_000;

describe("(1) слои", () => {
  it("разрешено во всех пяти слоях → разрешено", () => {
    const l = layersWith(Object.fromEntries(LAYER_NAMES.map((n) => [n, { allow: grant("task.update") }])));
    expect(effectiveRight(AGENT, "task.update", {}, NOW, l)).toMatchObject({ allowed: true, action: "task.update", actionClass: "operate" });
  });
  it.each(LAYER_NAMES.map((n) => [n]))("разрешено в четырёх слоях, слой %s не разрешает → запрещено, слой назван", (missing) => {
    const l = layersWith(Object.fromEntries(LAYER_NAMES.map((n) => [n, { allow: n === missing ? grant("task.view") : grant("task.update") }])));
    expect(effectiveRight(AGENT, "task.update", {}, NOW, l)).toEqual({ allowed: false, code: "not_granted", layer: missing });
  });
  it("явный запрет побеждает разрешение того же и других слоёв", () => {
    const l = layersWith({ organization: { allow: grant("task.update") }, project: { allow: grant("task.update"), deny: grant("task.update") }, role: { allow: grant("task.update") } });
    expect(effectiveRight(AGENT, "task.update", {}, NOW, l)).toEqual({ allowed: false, code: "explicit_deny", layer: "project" });
  });
  it("запрет в слое «платформа» (потолок BB) тоже побеждает", () => {
    const l = layersWith({ platform: { allow: "all", deny: grant("command.run") } });
    expect(effectiveRight(AGENT, "command.run", {}, NOW, l)).toEqual({ allowed: false, code: "explicit_deny", layer: "platform" });
  });
  it("запись с областью действует только в своей области", () => {
    const l = layersWith({ project: { allow: [{ action: "task.update", scope: { project: "p1" } }] } });
    expect(effectiveRight(AGENT, "task.update", { project: "p1", task: "x" }, NOW, l).allowed).toBe(true);
    expect(effectiveRight(AGENT, "task.update", { project: "p2" }, NOW, l)).toEqual({ allowed: false, code: "not_granted", layer: "project" });
    expect(effectiveRight(AGENT, "task.update", {}, NOW, l)).toEqual({ allowed: false, code: "not_granted", layer: "project" });
  });
  it("добавление слоя не расширяет право", () => {
    const base = layersWith({ role: { allow: grant("task.update") } });
    const narrower = layersWith({ role: { allow: grant("task.update") }, task: { allow: grant("task.view") } });
    expect(effectiveRight(AGENT, "task.update", {}, NOW, base).allowed).toBe(true);
    expect(effectiveRight(AGENT, "task.update", {}, NOW, narrower).allowed).toBe(false);
  });
});

describe("(2) роль и ревизия профиля (A32)", () => {
  it("слой роли без workspace.write → workspace.write отклонён, task.view разрешён", () => {
    const l = layersWith({ role: { allow: grant("task.view", "context.request") } });
    expect(effectiveRight(AGENT, "workspace.write", {}, NOW, l)).toEqual({ allowed: false, code: "not_granted", layer: "role" });
    expect(effectiveRight(AGENT, "task.view", {}, NOW, l).allowed).toBe(true);
  });
  it("субъект не несёт названия роли: право берётся только из слоёв", () => {
    expect(Object.keys(AGENT).sort()).toEqual(["assurance", "attemptId", "id", "invariantClass", "kind", "profileId"]);
  });
});

describe("(3) supervision", () => {
  const SUP: PermissionSubject = { kind: "automation", id: "commissar", assurance: "internal", invariantClass: "supervision" };
  it.each(["criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"])("%s → unknown_action_for_subject", (a) => {
    expect(effectiveRight(SUP, a, {}, NOW, layersWith())).toEqual({ allowed: false, code: "unknown_action_for_subject" });
  });
  it("обычное действие автоматизации в тех же слоях разрешено", () => {
    expect(effectiveRight(SUP, "task.view", {}, NOW, layersWith()).allowed).toBe(true);
  });
});

describe("(4) not_after", () => {
  const T = 50_000;
  const l = layersWith({ role: { allow: [{ action: "task.update", not_after: T }] } });
  it("T−1 мс разрешено", () => expect(effectiveRight(AGENT, "task.update", {}, T - 1, l).allowed).toBe(true));
  it("T мс (включительно) разрешено", () => expect(effectiveRight(AGENT, "task.update", {}, T, l).allowed).toBe(true));
  it("T+1 мс запрещено: expired", () => expect(effectiveRight(AGENT, "task.update", {}, T + 1, l)).toEqual({ allowed: false, code: "expired", layer: "role" }));
  it("истёкшая запись и действующая рядом: действует", () => {
    const m = layersWith({ role: { allow: [{ action: "task.update", not_after: 1 }, { action: "task.update" }] } });
    expect(effectiveRight(AGENT, "task.update", {}, T, m).allowed).toBe(true);
  });
  it("запрет с not_after перестаёт действовать после срока", () => {
    const m = layersWith({ role: { allow: "all", deny: [{ action: "task.update", not_after: T }] } });
    expect(effectiveRight(AGENT, "task.update", {}, T, m).allowed).toBe(false);
    expect(effectiveRight(AGENT, "task.update", {}, T + 1, m).allowed).toBe(true);
  });
});

describe("(5) неизвестное действие", () => {
  it.each(["code.write", "root", "", "task", "task.view ", "TASK.VIEW"])("%j → unknown_action", (a) => {
    expect(effectiveRight(U2, a, {}, NOW, layersWith())).toEqual({ allowed: false, code: "unknown_action" });
  });
});

describe("классы субъектов и уровни", () => {
  it("admin недоступен агенту и автоматизации, даже если слои разрешают", () => {
    const l = layersWith({ role: { allow: grant("grant.expand") } });
    expect(effectiveRight(AGENT, "grant.expand", {}, NOW, l)).toEqual({ allowed: false, code: "unknown_action_for_subject" });
    expect(effectiveRight({ ...AGENT, kind: "automation", assurance: "internal" }, "grant.expand", {}, NOW, l).allowed).toBe(false);
  });
  it("CLI владельца без доказательства (A0): govern и admin закрыты, чтение открыто", () => {
    const cli: PermissionSubject = { ...U2, assurance: "A0" };
    expect(effectiveRight(cli, "grant.expand", {}, NOW, layersWith())).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(effectiveRight(cli, "criteria.modify", {}, NOW, layersWith(), { taskAuthor: { actor_id: "x" } })).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(effectiveRight(cli, "task.view", {}, NOW, layersWith()).allowed).toBe(true);
  });
  it("(8) A1 claimed: A0-действия и result.report разрешены; review.verify, acceptance.record, task.assign — нет", () => {
    const claimed: PermissionSubject = { ...AGENT, assurance: "A1claimed" };
    const l = layersWith();
    for (const a of ["task.view", "comment.add", "freeze_new", "request_stop", "task.pause", "result.report"]) {
      expect(effectiveRight(claimed, a, {}, NOW, l).allowed, a).toBe(true);
    }
    for (const a of ["review.verify", "acceptance.record", "task.assign", "task.update", "mcp.call", "workspace.write", "change.decide"]) {
      expect(effectiveRight(claimed, a, {}, NOW, l), a).toEqual({ allowed: false, code: "claimed_closed_set" });
    }
  });
  it("(8) пересечение с профилем не расширяет набор claimed", () => {
    const claimed: PermissionSubject = { ...AGENT, assurance: "A1claimed" };
    const l = layersWith({ role: { allow: grant("review.verify", "acceptance.record") } });
    expect(effectiveRight(claimed, "review.verify", {}, NOW, l, { resultAuthors: [] }).allowed).toBe(false);
  });
  it("(10) result.report: A1 claimed разрешён, A0 — нет", () => {
    expect(effectiveRight({ ...AGENT, assurance: "A1claimed" }, "result.report", {}, NOW, layersWith()).allowed).toBe(true);
    expect(effectiveRight({ ...AGENT, assurance: "A0" }, "result.report", {}, NOW, layersWith()).allowed).toBe(false);
  });
});
