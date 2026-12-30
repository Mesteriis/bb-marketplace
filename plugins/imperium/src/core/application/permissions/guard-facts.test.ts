// P3B-05d, приёмка 05d-3: проверка права команды с фактами. Попытка берётся из основания (долг QA-07), предел класса
// доказательства действует на каждое проверяемое действие (находка 4 ревью T1349).
import { describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import type { GuardRequest } from "../execute.ts";
import type { CommandFacts } from "../registry.ts";
import { attemptOfBasis, type AttemptBasis } from "../subject.ts";
import type { PermissionLayers } from "./effective.ts";
import { createPermissionGuard, type PermissionSnapshot } from "./guard.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const SNAP: PermissionSnapshot = {
  layers: L, invariantClass: "ordinary", profileId: "prof-b", facts: { resultAuthors: [{ profile_id: "prof-a", attempt_id: "att-a" }], pause: null },
};
const NOW = 1_000;
const MINUTE = 60_000;

const agent: CommandActor = { kind: "agent", id: "ag", via: "tool", assurance: "A1attested", env_mode: "P", id_permanent: true };
const owner: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const basis: AttemptBasis = { type: "attempt", id: "at-1", taskId: "task-1", profileRevisionId: "prof-rev-1" };

const facts = (over: Partial<CommandFacts> = {}): CommandFacts =>
  ({ commandId: "c-1", requestHash: "h-1", assurance: "A1attested", basis: undefined, ownerProof: undefined, ...over });

function probe(over: { actor?: CommandActor; action?: string; attemptId?: string | undefined; facts?: CommandFacts } = {}) {
  const seen: (string | undefined)[] = [];
  const guard = createPermissionGuard({
    loadSnapshot: (request) => { seen.push(request.attemptId); return SNAP; }, ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const request: GuardRequest = {
    action: over.action ?? "task.update", name: "x.y", actor: over.actor ?? agent, scope: {}, attemptId: over.attemptId, now: NOW,
    reader: undefined as never, facts: over.facts ?? facts(),
  };
  return { decision: guard.forExecute(request), seen };
}

describe("попытка для проверки права — из основания фактов (QA-07)", () => {
  it("(а) факты без основания, attemptId в поле запроса — прав попытки нет", () => {
    const { decision, seen } = probe({ attemptId: "at-1" });
    expect(decision).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(seen).toEqual([undefined]);
  });

  it("(б) основание-попытка в фактах, поле attemptId не задано — решение как при совпадающих проекциях", () => {
    const derived = probe({ facts: facts({ basis }) });
    const matching = probe({ facts: facts({ basis }), attemptId: "at-1" });
    expect(derived.decision).toEqual({ allowed: true, permission: { action: "task.update", class: "operate", layers: ["organization", "project", "role", "task", "platform"] } });
    expect(matching.decision).toEqual(derived.decision);
    expect(derived.seen).toEqual(["at-1"]);
  });

  it("(в) основание иного вида с идентификатором — не попытка", () => {
    const other = { type: "session", id: "s-1" } as never as AttemptBasis;
    expect(attemptOfBasis(other)).toBeUndefined();
    expect(attemptOfBasis(basis)).toBe("at-1");
    expect(attemptOfBasis(undefined)).toBeUndefined();
    const { decision, seen } = probe({ attemptId: "s-1", facts: facts({ basis: other }) });
    expect(decision).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(seen).toEqual([undefined]);
  });
});

describe("запрос без фактов", () => {
  // Только команда с фактами идёт как «запрос владельца без подписи»: прямой вызов уровень субъекта не поднимает.
  it.each([["user A0 через ui", { ...owner, assurance: "A0" } as const]])("%s, grant.expand — assurance_too_low, а не approval_required", (_name, actor) => {
    const guard = createPermissionGuard({ loadSnapshot: () => SNAP, ownerConfigured: () => true, ownerProofEnabled: true });
    const request: GuardRequest = { action: "grant.expand", name: "x.y", actor, scope: {}, attemptId: undefined, now: NOW, reader: undefined as never };
    expect(guard.forExecute(request)).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(guard.forExecute({ ...request, facts: facts({ assurance: "A0" }) })).toEqual({ allowed: false, code: "approval_required" });
  });
});

describe("(д) срок доказательства — по каждому проверяемому действию", () => {
  const proven = (ttl: number, action: string) =>
    probe({ actor: owner, action, facts: facts({ assurance: "A2", ownerProof: { envMode: "P", kind: "primary", not_after: NOW + ttl } }) }).decision;

  it("grant.expand: 11 минут — proof_ttl_too_long", () => {
    expect(proven(11 * MINUTE, "grant.expand")).toEqual({ allowed: false, code: "proof_ttl_too_long" });
  });
  it("grant.expand: ровно 10 минут — отказа по сроку нет", () => {
    expect(proven(10 * MINUTE, "grant.expand")).toMatchObject({ allowed: true, permission: { action: "grant.expand", env_mode: "P" } });
  });
  it("acceptance.record: 31 минута — proof_ttl_too_long, 30 минут — без отказа", () => {
    expect(proven(31 * MINUTE, "acceptance.record")).toEqual({ allowed: false, code: "proof_ttl_too_long" });
    expect(proven(30 * MINUTE, "acceptance.record")).toMatchObject({ allowed: true, permission: { action: "acceptance.record" } });
  });
  it.each([5, 11, 10, 24 * 60])(
    "task.update не зависит от срока доказательства: %i мин", (minutes) => {
      expect(proven(minutes * MINUTE, "task.update")).toEqual({
        allowed: true, permission: { action: "task.update", class: "operate", layers: ["organization", "project", "role", "task", "platform"] },
      });
    },
  );
});
