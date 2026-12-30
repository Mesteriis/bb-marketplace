// P3B-02: разделение обязанностей и инварианты классов (карточка (6), (7), (9); ADR-0006 §4).
import { describe, expect, it } from "vitest";
import { effectiveRight, type PermissionLayers, type PermissionSubject } from "./effective.ts";
import { check } from "./guard.ts";
import { ASSASSINORUM_NEVER, sameIdentity, separationDenial } from "./separation.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const NOW = 1;
const owner: PermissionSubject = { kind: "user", id: "owner", assurance: "A2", invariantClass: "ordinary", envMode: "G" };
const agent: PermissionSubject = { idPermanent: true, kind: "agent", id: "ag1", assurance: "A1attested", invariantClass: "ordinary", profileId: "prof-a", attemptId: "att-1", envMode: "P" };

describe("(6) автор задачи не меняет её критерии", () => {
  // ADR-0006 §4 (D733): у владельца с доказательством (A2) как автора ограничения нет.
  it.each([["actor_id", { actor_id: "owner" }], ["profile_id", { profile_id: "prof-o" }], ["attempt_id", { attempt_id: "att-o" }]])(
    "(К1) владелец A2 — автор по %s → разрешено", (_field, taskAuthor) => {
      const author: PermissionSubject = { ...owner, profileId: "prof-o", attemptId: "att-o" };
      expect(effectiveRight(author, "criteria.modify", {}, NOW, L, { taskAuthor }).allowed).toBe(true);
    });
  it.each([["факта нет", undefined], ["пустой факт", {}], ["пустой идентификатор", { actor_id: " " }]])(
    "(К2) владелец A2, %s → snapshot_unavailable", (_name, taskAuthor) => {
      expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor })).toEqual({ allowed: false, code: "snapshot_unavailable" });
    });
  it.each<[string, PermissionSubject]>([["агент attested", agent], ["пользователь A0", { ...owner, assurance: "A0" }]])(
    "(К3) %s — автор → separation_violation", (_name, subject) => {
      expect(separationDenial(subject, "criteria.modify", { taskAuthor: { actor_id: subject.id } })).toBe("separation_violation");
    });
  // Уровень A2 без подтверждения — искусственный вход: так проверка права видит пользователя панели без подписи.
  it.each([
    ["пользователь ui без доказательства", { kind: "user", id: "owner", via: "ui", assurance: "A2" }, "approval_required"],
    ["агент", { kind: "agent", id: "owner", via: "tool", assurance: "A1attested", attempt_id: "att-1" }, "unknown_action_for_subject"],
  ] as const)("(К4) через проверку права: %s, автор — он сам → %s", (_name, actor, code) => {
    expect(check({
      action: "criteria.modify", actor, attemptId: (actor as { attempt_id?: string }).attempt_id, scope: {}, now: NOW,
      ownerConfigured: true, ownerProofEnabled: true,
      snapshot: { layers: L, invariantClass: "ordinary", facts: { taskAuthor: { actor_id: "owner" } } },
    })).toEqual({ allowed: false, code });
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
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, { pause })).toEqual({ allowed: false, code: "separation_violation" });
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
  const as: PermissionSubject = { idPermanent: true, kind: "agent", id: "as1", assurance: "A1attested", invariantClass: "assassinorum", profileId: "pa", attemptId: "a" };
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

describe("приёмщику-агенту нужен постоянный идентификатор (D376, выход (7))", () => {
  const independent = { resultAuthors: [{ actor_id: "exec-7", profile_id: "prof-b", attempt_id: "att-2" }] };
  const derived: PermissionSubject = { ...agent, id: "attempt:att-9", idPermanent: false };
  const unmarked: PermissionSubject = { kind: "agent", id: "exec-8", assurance: "A1attested", invariantClass: "ordinary", profileId: "prof-a", attemptId: "att-1", envMode: "P" };

  it.each([["признак «не постоянный»", derived], ["признака нет", unmarked]])("%s → identity_not_permanent при независимых авторах", (_n, subject) => {
    for (const action of ["review.verify", "acceptance.record"]) {
      expect(effectiveRight(subject, action, {}, NOW, L, independent)).toEqual({ allowed: false, code: "identity_not_permanent" });
    }
  });

  it("отказ раньше сравнения с авторами: совпадение профиля не меняет код", () => {
    expect(separationDenial(derived, "acceptance.record", { resultAuthors: [{ actor_id: "x", profile_id: "prof-a" }] })).toBe("identity_not_permanent");
  });

  it("постоянный идентификатор, не совпадающий с авторами, приёмку проходит", () => {
    expect(effectiveRight(agent, "acceptance.record", {}, NOW, L, independent).allowed).toBe(true);
  });

  it("постоянный идентификатор автора → separation_violation", () => {
    expect(separationDenial({ ...agent, id: "exec-7" }, "acceptance.record", independent)).toBe("separation_violation");
  });

  // Эталон QD-03 после P3B-05b до этих сравнений не доходит: их держит этот тест.
  it.each([["попытки", { attemptId: undefined }], ["профиля", { profileId: undefined }]])(
    "у приёмщика с постоянным идентификатором нет %s → snapshot_unavailable", (_n, missing) => {
      const subject = { ...agent, ...missing } as unknown as PermissionSubject;
      for (const action of ["review.verify", "acceptance.record"] as const) {
        expect(separationDenial(subject, action, independent)).toBe("snapshot_unavailable");
      }
    });

  it("владельца правило не касается", () => {
    expect(separationDenial(owner, "acceptance.record", independent)).toBeUndefined();
  });
});
