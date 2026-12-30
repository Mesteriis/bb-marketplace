// T240: исправления по ревью T235 (пробы P1–P7). Ожидаемые значения — литералы из ревью, ADR-0006 §1, §4, §5, `permissions.md`.
import { describe, expect, it } from "vitest";
import { APPLICATION_KEYS } from "../../i18n/keys/application.ts";
import type { CommandActor } from "../envelope.ts";
import { DENY_CODES, effectiveRight, type PermissionLayers, type PermissionSubject } from "./effective.ts";
import { check as rawCheck, createPermissionGuard, type PermissionSnapshot } from "./guard.ts";
/** Флаги S-03/S-04 открыты: тесты ниже проверяют правила по существу; закрытое состояние по умолчанию — в блоках S2-01. */
const check: typeof rawCheck = (input) => rawCheck({ ownerConfigured: true, ownerProofEnabled: true, ...input });
import { checkRevisionRights } from "./templates.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const agent: PermissionSubject = { kind: "agent", id: "ag1", assurance: "A1attested", invariantClass: "ordinary", profileId: "prof-a", attemptId: "att-1", envMode: "P" };
const NOW = 1;

describe("R-01: запрет с областью не обходится отсутствием или искажением ключа области", () => {
  const denyP1: PermissionLayers = { ...L, organization: { allow: "all", deny: [{ action: "task.update", scope: { project: "p1" } }] } };
  it.each([
    ["ключ области не указан (проба P1)", { task: "t1" }],
    ["область пуста", {}],
    ["пустая строка", { project: "" }],
    ["пробелы", { project: "   " }],
    ["лишние пробелы", { project: " p1 " }],
    ["иной регистр", { project: "P1" }],
    ["тот же ключ", { project: "p1", task: "t1" }],
  ])("%s → explicit_deny", (_n, scope) => {
    expect(effectiveRight(agent, "task.update", scope, NOW, denyP1)).toEqual({ allowed: false, code: "explicit_deny", layer: "organization" });
  });
  it("иной проект запретом не затронут", () => {
    expect(effectiveRight(agent, "task.update", { project: "p2" }, NOW, denyP1).allowed).toBe(true);
  });
  it("разрешение остаётся строгим: запись с областью не разрешает команду без ключа области или с искажённым", () => {
    const allowP1: PermissionLayers = { ...L, role: { allow: [{ action: "task.update", scope: { project: "p1" } }] } };
    for (const scope of [{}, { task: "t1" }, { project: "" }, { project: "P1" }, { project: " p1" }]) {
      expect(effectiveRight(agent, "task.update", scope, NOW, allowP1), JSON.stringify(scope)).toEqual({ allowed: false, code: "not_granted", layer: "role" });
    }
    expect(effectiveRight(agent, "task.update", { project: "p1" }, NOW, allowP1).allowed).toBe(true);
  });
});

describe("R-03: пауза — «тот же субъект», а не тот же профиль", () => {
  it("чужой агент с тем же профилем не снимает непроверенную паузу (проба P3)", () => {
    const other: PermissionSubject = { ...agent, id: "ag2", attemptId: "att-2" };
    const pause = { by: "unverified", setBy: { actor_id: "ag1", profile_id: "prof-a", attempt_id: "att-1" } } as const;
    expect(effectiveRight(other, "task.resume", {}, NOW, L, { pause })).toEqual({ allowed: false, code: "pause_owned_by_owner" });
    expect(effectiveRight(agent, "task.resume", {}, NOW, L, { pause }).allowed).toBe(true);
  });
});

describe("R-04: нет факта о паузе — отказ закрыт", () => {
  const auto: PermissionSubject = { kind: "automation", id: "commissar", assurance: "internal", invariantClass: "supervision" };
  it("без фактов и без факта pause → snapshot_unavailable (проба P2)", () => {
    expect(effectiveRight(auto, "task.resume", {}, NOW, L)).toEqual({ allowed: false, code: "snapshot_unavailable" });
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, {})).toEqual({ allowed: false, code: "snapshot_unavailable" });
  });
  it("явное «паузы нет» (pause: null) → обычные правила", () => {
    expect(effectiveRight(auto, "task.resume", {}, NOW, L, { pause: null }).allowed).toBe(true);
  });
});

describe("R-05: приёмщик-агент без профиля или попытки", () => {
  it.each([["profileId"], ["attemptId"]])("нет %s → identity_not_permanent (проба P4)", (field) => {
    const s = { ...agent } as Record<string, unknown>;
    delete s[field];
    for (const action of ["review.verify", "acceptance.record"]) {
      expect(effectiveRight(s as unknown as PermissionSubject, action, {}, NOW, L, { resultAuthors: [{ profile_id: "prof-a" }] }), `${field}:${action}`).toEqual({ allowed: false, code: "identity_not_permanent" });
    }
  });
  it("владельцу профиль не нужен", () => {
    const owner: PermissionSubject = { kind: "user", id: "o", assurance: "A2", invariantClass: "ordinary" };
    expect(effectiveRight(owner, "acceptance.record", {}, NOW, L, { resultAuthors: [] }).allowed).toBe(true);
  });
});

describe("R-06: A2 только у владельца; govern/admin заблокированы до OwnerProof", () => {
  it("agent/A2 → change.decide отказ (проба P5), A3 у не-peer — отказ", () => {
    expect(effectiveRight({ ...agent, assurance: "A2" }, "change.decide", {}, NOW, L)).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(effectiveRight({ ...agent, assurance: "A2" }, "task.update", {}, NOW, L)).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(effectiveRight({ ...agent, assurance: "A3" }, "task.view", {}, NOW, L)).toEqual({ allowed: false, code: "assurance_too_low" });
  });
  const snap: PermissionSnapshot = { layers: L, invariantClass: "ordinary", profileId: "p", facts: { resultAuthors: [] } };
  const user = (assurance: "A2" | "A0"): CommandActor => ({ kind: "user", id: "owner", via: "ui", assurance, env_mode: "G" });
  it.each(["grant.expand", "release.publish", "criteria.modify", "change.decide", "review.verify", "acceptance.record", "node.admit"])(
    "%s без проверенного OwnerProof → approval_required (проба P5b)", (action) => {
      const r = check({ actor: user("A2"), attemptId: undefined, action, scope: {}, now: NOW, snapshot: { ...snap, facts: { resultAuthors: [], taskAuthor: { actor_id: "x" } } } });
      expect(r).toEqual({ allowed: false, code: "approval_required" });
    },
  );
  it("с подтверждённым OwnerProof (зависимость P3B-03) govern разрешается; operate и observe от гейта не зависят", () => {
    expect(check({ actor: user("A2"), attemptId: undefined, action: "grant.expand", scope: {}, now: NOW, snapshot: snap, ownerProofVerified: true, ownerEnvMode: "G" }).allowed).toBe(true);
    expect(check({ actor: user("A2"), attemptId: undefined, action: "task.update", scope: {}, now: NOW, snapshot: snap, ownerProofVerified: true }).allowed).toBe(true);
    expect(check({ actor: user("A0"), attemptId: undefined, action: "task.view", scope: {}, now: NOW, snapshot: snap }).allowed).toBe(true);
  });
  it("отказ по субъекту точнее гейта: агенту admin — unknown_action_for_subject", () => {
    expect(check({ actor: { kind: "agent", id: "a", via: "tool", assurance: "A1attested" }, attemptId: "x", action: "grant.expand", scope: {}, now: NOW, snapshot: snap }))
      .toEqual({ allowed: false, code: "unknown_action_for_subject" });
  });
  it("execute-guard по умолчанию блокирует govern; проверенное доказательство в фактах его открывает", () => {
    const req = { action: "grant.expand", name: "x.y", actor: user("A2"), scope: {}, attemptId: undefined, now: NOW, reader: undefined as never };
    expect(createPermissionGuard({ loadSnapshot: () => snap }).forExecute(req)).toEqual({ allowed: false, code: "approval_required" });
    const facts = { commandId: "c-1", requestHash: "h-1", assurance: "A2", basis: undefined, ownerProof: { envMode: "G", kind: "primary", not_after: NOW } } as const;
    expect(createPermissionGuard({ loadSnapshot: () => snap, ownerConfigured: () => true, ownerProofEnabled: true }).forExecute({ ...req, facts }).allowed).toBe(true);
  });
});

describe("R-08: каждый код отказа guard имеет ключ и русскую строку области application", () => {
  const LITERAL = [
    "unknown_action", "unknown_action_for_subject", "assurance_too_low", "claimed_closed_set", "explicit_deny", "not_granted", "expired",
    "separation_violation", "env_mode_required", "pause_owned_by_owner", "snapshot_unavailable", "approval_required", "identity_not_permanent",
  ];
  it("перечень кодов — литерал", () => {
    expect([...DENY_CODES]).toEqual(LITERAL);
  });
  it.each([...LITERAL, "guard_invalid"])("%s → permission.reason.%s в области application", (code) => {
    expect((APPLICATION_KEYS as readonly string[]).includes(`permission.reason.${code}`)).toBe(true);
  });
});

describe("R-09: решение grant.expand проверяется, записи сравниваются целиком", () => {
  const e = (action: string, extra: object = {}) => ({ action: action as never, ...extra });
  const approved = (ids: string[]) => (id: string) => ids.includes(id);
  const prev = { allow: [e("task.view"), e("task.update", { scope: { project: "p1" }, not_after: 100 })], deny: [e("workspace.write")] };
  it("произвольная строка не решение (проба P6b)", () => {
    const next = { allow: [...prev.allow, e("mcp.call")], deny: prev.deny };
    expect(checkRevisionRights(prev, next, { id: "x", isApproved: approved([]) })).toEqual({ ok: false, code: "grant_expand_required", actions: ["mcp.call"] });
    expect(checkRevisionRights(prev, next, { id: "d1", isApproved: approved(["d1"]) })).toEqual({ ok: true });
    expect(checkRevisionRights(prev, next, { isApproved: approved(["d1"]) }).ok).toBe(false);
  });
  it("снятие запрета без решения → отказ", () => {
    expect(checkRevisionRights(prev, { allow: prev.allow, deny: [] }, { isApproved: approved([]) })).toEqual({ ok: false, code: "grant_expand_required", actions: ["workspace.write"] });
  });
  it("область {project} → {} без решения → отказ; срок продлён или снят → отказ", () => {
    const widen = { allow: [prev.allow[0], e("task.update", { not_after: 100 })], deny: prev.deny } as never;
    expect(checkRevisionRights(prev, widen, { isApproved: approved([]) })).toEqual({ ok: false, code: "grant_expand_required", actions: ["task.update"] });
    const longer = { allow: [prev.allow[0], e("task.update", { scope: { project: "p1" }, not_after: 200 })], deny: prev.deny } as never;
    expect(checkRevisionRights(prev, longer, { isApproved: approved([]) }).ok).toBe(false);
    const forever = { allow: [prev.allow[0], e("task.update", { scope: { project: "p1" } })], deny: prev.deny } as never;
    expect(checkRevisionRights(prev, forever, { isApproved: approved([]) }).ok).toBe(false);
  });
  it("слой «all» вместо списка — расширение; сужение и равенство решения не требуют", () => {
    expect(checkRevisionRights(prev, { allow: "all", deny: prev.deny }, { isApproved: approved([]) }).ok).toBe(false);
    const narrower = { allow: [e("task.update", { scope: { project: "p1", task: "t" }, not_after: 50 })], deny: [...prev.deny, e("command.run")] } as never;
    expect(checkRevisionRights(prev, narrower, { isApproved: approved([]) })).toEqual({ ok: true });
    expect(checkRevisionRights(prev, prev, { isApproved: approved([]) })).toEqual({ ok: true });
  });
  it("неизвестное действие отклоняется даже с решением", () => {
    expect(checkRevisionRights({ allow: [] }, { allow: [e("code.write")] }, { id: "d", isApproved: () => true })).toEqual({ ok: false, code: "unknown_action", actions: ["code.write"] });
  });
});
