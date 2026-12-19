// P3B-02: разделение обязанностей и инварианты классов (карточка (6), (7), (9); ADR-0006 §4).
import { describe, expect, it } from "vitest";
import { effectiveRight, type PermissionLayers, type PermissionSubject } from "./effective.ts";
import { ASSASSINORUM_NEVER, sameIdentity, separationDenial } from "./separation.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const NOW = 1;
const owner: PermissionSubject = { kind: "user", id: "owner", assurance: "A2", invariantClass: "ordinary", envMode: "G" };
const agent: PermissionSubject = { kind: "agent", id: "ag1", assurance: "A1attested", invariantClass: "ordinary", profileId: "prof-a", attemptId: "att-1", envMode: "P" };

describe("(6) автор задачи не меняет её критерии", () => {
  it("автор (по actor_id) → separation_violation", () => {
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor: { actor_id: "owner" } })).toEqual({ allowed: false, code: "separation_violation" });
  });
  it("не автор → разрешено", () => {
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor: { actor_id: "ag1" } }).allowed).toBe(true);
  });
  it("нет факта об авторе → отказ закрыт (snapshot_unavailable)", () => {
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L)).toEqual({ allowed: false, code: "snapshot_unavailable" });
  });
});

describe("автор ≠ приёмщик по идентичности, не по названию", () => {
  it.each([
    ["actor_id", { actor_id: "ag1" }],
    ["profile_id", { profile_id: "prof-a" }],
    ["attempt_id", { attempt_id: "att-1" }],
  ])("работа того же %s → separation_violation", (_n, author) => {
    for (const action of ["review.verify", "acceptance.record"]) {
      expect(effectiveRight(agent, action, {}, NOW, L, { resultAuthors: [{ actor_id: "someone" }, author] })).toEqual({ allowed: false, code: "separation_violation" });
    }
  });
  it("другая идентичность по всем полям → разрешено", () => {
    expect(effectiveRight(agent, "acceptance.record", {}, NOW, L, { resultAuthors: [{ actor_id: "ag2", profile_id: "prof-b", attempt_id: "att-2" }] }).allowed).toBe(true);
  });
  it("профиль не задан у субъекта — пустое совпадение не считается совпадением", () => {
    const noProfile: PermissionSubject = { ...agent, profileId: undefined as never };
    delete (noProfile as { profileId?: string }).profileId;
    expect(sameIdentity(noProfile, { profile_id: "prof-a" })).toBe(false);
    expect(sameIdentity(noProfile, {})).toBe(false);
  });
  it("нет факта об авторах → snapshot_unavailable", () => {
    expect(separationDenial(agent, "review.verify", undefined)).toBe("snapshot_unavailable");
  });
});

describe("пауза владельца (A19, §5б)", () => {
  const auto: PermissionSubject = { kind: "automation", id: "commissar", assurance: "internal", invariantClass: "supervision" };
  it("автоматизация и агент не снимают подписанную паузу владельца", () => {
    const pause = { by: "owner_signed", setBy: { actor_id: "owner" } } as const;
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, { pause })).toEqual({ allowed: false, code: "pause_owned_by_owner" });
    expect(effectiveRight(agent, "task.resume", {}, NOW, L, { pause })).toEqual({ allowed: false, code: "pause_owned_by_owner" });
  });
  it("владелец A2 снимает любую паузу", () => {
    expect(effectiveRight(owner, "task.resume", {}, NOW, L, { pause: { by: "owner_signed", setBy: { actor_id: "owner" } } }).allowed).toBe(true);
    expect(effectiveRight(owner, "task.resume", {}, NOW, L, { pause: { by: "unverified", setBy: { actor_id: "ag1" } } }).allowed).toBe(true);
  });
  it("непроверенную паузу снимает тот же субъект, чужой — нет", () => {
    const pause = { by: "unverified", setBy: { actor_id: "ag1" } } as const;
    expect(effectiveRight(agent, "task.resume", {}, NOW, L, { pause }).allowed).toBe(true);
    expect(effectiveRight({ ...agent, id: "ag2", profileId: "x", attemptId: "y" }, "task.resume", {}, NOW, L, { pause })).toEqual({ allowed: false, code: "pause_owned_by_owner" });
  });
  it("факт о паузе не загружен → отказ закрыт; загрузчик сообщил «паузы нет» (null) → обычные правила", () => {
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, {})).toEqual({ allowed: false, code: "snapshot_unavailable" });
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, { pause: null }).allowed).toBe(true);
  });
});

describe("(7) Ассасинорум (A82, R29)", () => {
  const as: PermissionSubject = { kind: "agent", id: "as1", assurance: "A1attested", invariantClass: "assassinorum", profileId: "pa", attemptId: "a" };
  it.each(ASSASSINORUM_NEVER)("%s недоступно: не действие словаря или отказ субъекту", (name) => {
    const r = effectiveRight(as, name, {}, NOW, L);
    expect(r.allowed).toBe(false);
  });
  it("литерал перечня запрещённого", () => {
    expect([...ASSASSINORUM_NEVER].sort()).toEqual(["acceptance.self", "audit.disable", "root", "secret.read"]);
  });
  it.each(["secret.read", "criteria.modify", "task.assign", "budget.raise", "pause.override", "retry.unbounded"])("%s → unknown_action_for_subject", (a) => {
    expect(effectiveRight(as, a, {}, NOW, L)).toEqual({ allowed: false, code: "unknown_action_for_subject" });
  });
  it.each(["root", "audit.disable", "acceptance.self"])("%s → unknown_action", (a) => {
    expect(effectiveRight(as, a, {}, NOW, L)).toEqual({ allowed: false, code: "unknown_action" });
  });
  it("своя работа не принимается: separation_violation", () => {
    expect(effectiveRight(as, "acceptance.record", {}, NOW, L, { resultAuthors: [{ actor_id: "as1" }] })).toEqual({ allowed: false, code: "separation_violation" });
  });
});
