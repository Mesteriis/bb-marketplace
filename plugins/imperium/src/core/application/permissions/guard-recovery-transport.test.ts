// P3B-03c (QA T368 F-1, ADR-0011 §2.4, permissions.md §2): `owner.recover.request|apply` принимают только транспорт `ui`.
// Ожидания — литералы из карточки: отказ `transport_not_allowed` и в обычном состоянии, и при закрытых флагах владельца.
import { describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import type { PermissionLayers } from "./effective.ts";
import { check, type PermissionSnapshot } from "./guard.ts";
import { actionClass, OWNER_UI_ONLY_TRANSPORT_ACTIONS, PERMISSION_ACTIONS } from "./vocab.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const SNAP: PermissionSnapshot = { layers: L, invariantClass: "ordinary", profileId: "p" };
const actor = (kind: CommandActor["kind"], via: CommandActor["via"], assurance: CommandActor["assurance"]): CommandActor => ({ kind, id: "x", via, assurance, env_mode: "P" });
const run = (a: CommandActor, action: string, flags: { configured?: boolean; enabled?: boolean } = {}, attemptId?: string) =>
  check({
    actor: a, attemptId, action, scope: {}, now: 5, snapshot: SNAP,
    ownerConfigured: flags.configured ?? true, ownerProofEnabled: flags.enabled ?? true,
  });

describe("P3B-03c: recover.request/apply — только ui", () => {
  it("словарь: транспортно ограниченные действия — ровно эти два (литерал)", () => {
    expect([...OWNER_UI_ONLY_TRANSPORT_ACTIONS].sort()).toEqual(["owner.recover.apply", "owner.recover.request"]);
  });
  it("P3B-03d R-08: действий класса recovery — ровно два (литерал) и каждое входит в перечень «только ui»; новое действие без записи в перечень краснит тест", () => {
    const recovery = PERMISSION_ACTIONS.filter((a) => actionClass(a) === "recovery");
    expect([...recovery].sort()).toEqual(["owner.recover.apply", "owner.recover.request"]);
    for (const a of recovery) expect(OWNER_UI_ONLY_TRANSPORT_ACTIONS.has(a), a).toBe(true);
  });
  it.each(["owner.recover.request", "owner.recover.apply"])("%s: агент via=tool A0 (код верный — guard его не видит) → transport_not_allowed", (action) => {
    expect(run(actor("agent", "tool", "A0"), action)).toEqual({ allowed: false, code: "transport_not_allowed" });
  });
  it.each([["cli"], ["federation"], ["tool"], ["scheduler"]] as const)("owner.recover.request через %s у пользователя → transport_not_allowed", (via) => {
    expect(run(actor("user", via, "A0"), "owner.recover.request")).toEqual({ allowed: false, code: "transport_not_allowed" });
    expect(run(actor("user", via, "A0"), "owner.recover.apply")).toEqual({ allowed: false, code: "transport_not_allowed" });
  });
  it("канал проверяется раньше флагов: при закрытых флагах — тот же transport_not_allowed, а не approval_required", () => {
    expect(run(actor("agent", "tool", "A0"), "owner.recover.apply", { configured: false, enabled: false })).toEqual({ allowed: false, code: "transport_not_allowed" });
  });
  it("via=ui, пользователь A0: открыто при настроенных флагах; при закрытом флаге — approval_required (прежнее поведение)", () => {
    expect(run(actor("user", "ui", "A0"), "owner.recover.request")).toMatchObject({ allowed: true, permission: { action: "owner.recover.request", class: "recovery" } });
    expect(run(actor("user", "ui", "A0"), "owner.recover.apply", { enabled: false })).toEqual({ allowed: false, code: "approval_required" });
  });
  it("другие действия владельца не затронуты: агент via=tool на admin-действие — прежний unknown_action_for_subject", () => {
    expect(run(actor("agent", "tool", "A0"), "owner.rotate")).toEqual({ allowed: false, code: "unknown_action_for_subject" });
  });
});
