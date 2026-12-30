// QD-03. Эталон снят с ce11db43914edb5553d2550dfcce644bbd501754 и дважды переписан по образцу D147: в P3B-05b
// (e79c36e28, приёмщику нужен постоянный идентификатор) и долгом D417 (его причина — identity_not_permanent).
// В P3B-13 (D733, класс замены «ADR-0006:63»): владелец с доказательством меняет критерии своей задачи — `separation/146`, `154`,
// `158` перестали быть отказом; в строках 38, 42, 46, 50, 150 изменился только журнал чтений (читаются вид и уровень субъекта).
// Порядок чтений различает ранние отказы даже при одинаковом коде.
import { expect, it } from "vitest";
import golden from "./qd-03.golden.json";
import { check, subjectFromActor, type CheckInput, type PermissionSnapshot } from "../../src/core/application/permissions/guard.ts";
import { separationDenial, type SeparationFacts } from "../../src/core/application/permissions/separation.ts";
import { checkRevisionRights } from "../../src/core/application/permissions/templates.ts";
import { assuranceDenial, type PermissionAction } from "../../src/core/application/permissions/vocab.ts";
import { isStoredResult } from "../../src/core/application/result.ts";

function observe<T>(value: T, calls: string[]): T {
  if (typeof value !== "object" || value === null) return value;
  return new Proxy(value, {
    get(target, key) {
      calls.push(String(key));
      return observe(Reflect.get(target, key), calls);
    },
  });
}

function record(run: (calls: string[]) => unknown) {
  const calls: string[] = [];
  try {
    const value = run(calls);
    return [typeof value, value ?? null, calls.join(" ")];
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return ["throw", error.name, error.message, calls.join(" ")];
  }
}

const masks = (bits: number) => Array.from({ length: 2 ** bits }, (_, i) => i);
const all = { allow: "all" } as const;
const layers = { organization: all, project: all, role: all, task: all, platform: all };
const snapshot: PermissionSnapshot = { layers, invariantClass: "ordinary", profileId: "p", facts: { resultAuthors: [] } };
const owner = { kind: "user", id: "x", via: "ui", assurance: "A2", env_mode: "P" } as const;
const agent = { ...owner, kind: "agent", assurance: "A1attested" } as const;
const input: CheckInput = {
  actor: owner, action: "review.verify", attemptId: "a", snapshot, now: 1, scope: {},
  ownerConfigured: true, ownerProofEnabled: true, ownerProofVerified: true, ownerEnvMode: "G",
};

function subjects() {
  return [agent, owner, { ...agent, assurance: "A1claimed" } as const].flatMap(actor =>
    masks(5).map(m => record(log => subjectFromActor(
      observe({ ...actor, via: m & 1 ? "cli" : "ui", env_mode: m & 2 ? undefined : "G" } as const, log),
      m & 4 ? undefined : "a", observe({ ...snapshot, profileId: m & 8 ? undefined : "p" }, log), !!(m & 16),
    ))));
}

function guardCase(data: CheckInput) {
  return record(log => check(observe(data, log)));
}

function approvals(action: string) {
  return masks(6).map(m => guardCase({
    ...input, action, ownerProofVerified: !(m & 1), ownerConfigured: !(m & 2), ownerProofEnabled: !(m & 4),
    ownerEnvMode: m & 8 ? undefined : "G", actor: { ...owner, via: m & 16 ? "tool" : "ui" },
    snapshot: m & 32 ? { ...snapshot, layers: { ...layers, role: { allow: [] } } } : snapshot,
  }));
}

function conflicts() {
  return masks(6).map(m => guardCase({
    ...input, actor: { ...agent, via: m & 1 ? "cli" : "tool" }, attemptId: m & 2 ? undefined : "a",
    action: m & 4 ? "invalid" : "acceptance.record",
    snapshot: m & 8 ? undefined : {
      ...snapshot, facts: { resultAuthors: m & 16 ? [{ actor_id: "x" }] : [] },
      layers: { ...layers, task: m & 32 ? { ...all, deny: [{ action: "acceptance.record" }] } : all },
    },
  }));
}

function grants() {
  return [owner, agent].flatMap(actor => (["P", "G", undefined] as const).flatMap(env_mode =>
    ["review.verify", "acceptance.record", "task.view", "change.decide", "grant.expand", "owner.recover.apply"].map(action =>
      guardCase({ ...input, action, actor: { ...actor, env_mode }, ownerEnvMode: env_mode }))));
}

const subject = { ...agent, invariantClass: "ordinary", profileId: "p", attemptId: "a" } as const;
function reviews(action: PermissionAction) {
  return masks(6).map(m => record(log => separationDenial(observe({
    ...subject, profileId: m & 1 ? undefined : "p", attemptId: m & 2 ? undefined : "a",
  }, log), action, observe({ resultAuthors: [
    { actor_id: m & 4 ? "x" : "y", profile_id: m & 8 ? "p" : "q", attempt_id: m & 16 ? "a" : "b" },
    { actor_id: m & 32 ? " " : "z" },
  ] }, log))));
}

function separation() {
  const identities = [undefined, {}, { actor_id: "x" }, { actor_id: "y" }, { profile_id: "p" }, { attempt_id: "a" }];
  const facts: (SeparationFacts | undefined)[] = [undefined, { pause: null }, { resultAuthors: [] }];
  for (const id of identities) {
    facts.push({ taskAuthor: id }, { resultAuthors: id && [id] });
    for (const by of ["owner_signed", "unverified"] as const) facts.push({ pause: { by, setBy: id ?? {} } });
  }
  return [subject, { ...subject, ...owner }].flatMap(who =>
    (["task.resume", "criteria.modify", "task.view", "review.verify"] as const).flatMap(action =>
      facts.map(f => record(log => separationDenial(observe(who, log), action, observe(f, log))))));
}

function assurance() {
  const actions = ["task.view", "task.create", "result.report", "review.verify", "owner.rotate", "owner.recover.apply", "change.decide"] as const;
  return (["user", "agent", "automation", "peer_node"] as const).flatMap(kind =>
    (["A0", "A1claimed", "A1attested", "A2", "internal", "A3"] as const).flatMap(level =>
      actions.map(action => record(() => assuranceDenial(kind, level, action)))));
}

const entry = { action: "task.view", scope: { task: "x" }, not_after: 1 } as const;
function revisions() {
  return masks(6).map(m => record(log => checkRevisionRights(
    observe({ allow: [entry], deny: [entry] }, log),
    observe({
      allow: m & 1 ? "all" : [entry, { action: "bad" as PermissionAction }],
      deny: m & 2 ? [{ action: "invalid" as PermissionAction }] : [],
    } as const, log),
    observe({
      id: m & 4 ? undefined : m & 8 ? " " : "d",
      isApproved(id: string) {
        log.push("approve", id);
        if (m & 16) throw new Error("approval unavailable");
        return !!(m & 32);
      },
    }, log),
  )));
}

function scopes() {
  const entries = [0, 1, 2, undefined].flatMap(not_after =>
    [undefined, { task: "x" }, { task: "y" }].map(scope => ({ ...entry, scope, not_after })));
  const variants = [all, { allow: [] }, ...entries.map(e => ({ allow: [e], deny: [e] }))];
  const fixed = { allow: [entry], deny: [entry] };
  return variants.flatMap(layer => [[layer, fixed], [fixed, layer]].map(([prev, next]) =>
    record(log => checkRevisionRights(observe(prev, log), observe(next, log), { isApproved: () => { throw Error("нет id"); } }))));
}

const error = { code: "x", i18n_key: "error.x", params: {}, retryable: false };
function stored() {
  return ["ok", "accepted_pending", "rejected", "conflict", "unknown", "bad"].flatMap(status =>
    masks(6).map(m => record(log => isStoredResult(observe({
      status, entity_refs: m & 1 ? null : [{ type: "task", id: "", rev: m & 2 ? 0.5 : 0 }],
      new_rev: m & 4 ? 1.5 : 1, error: m & 8 ? undefined : m & 16 ? { ...error, original_detail: 0 } : error,
      event_id: m & 32 ? null : "e",
    }, log)))));
}

function revisionConflicts() {
  const unknown = { action: "missing" as PermissionAction };
  return masks(6).map(m => record(log => checkRevisionRights(
    observe({ allow: [entry], deny: [entry] }, log),
    observe({
      allow: [m & 1 ? { action: "task.create" } : entry, ...(m & 2 ? [unknown] : [])],
      deny: [...(m & 4 ? [] : [entry]), ...(m & 8 ? [unknown] : [])],
    } as const, log),
    { id: m & 16 ? undefined : "d", isApproved(id) { log.push("approve", id); return !!(m & 32); } },
  )));
}

function storedConflicts() {
  return masks(6).map(m => record(log => isStoredResult(observe({
    status: m & 1 ? "invalid" : "ok", entity_refs: m & 2 ? [null] : [],
    event_id: m & 4 ? false : m & 8 ? null : "e", new_rev: m & 16 ? "1" : undefined,
    error: m & 32 ? null : undefined,
  }, log))));
}

// Биты 1, 2, 4 — нет доказательства A2, отказ роли, собственный результат.
function ownerConflicts() {
  return masks(3).map(m => guardCase({
    ...input, ownerProofVerified: !(m & 1),
    snapshot: {
      ...snapshot, layers: { ...layers, role: m & 2 ? { allow: [] } : all },
      facts: { resultAuthors: m & 4 ? [{ actor_id: "x" }] : [] },
    },
  }));
}

function cases() {
  const task = { allow: [{ action: "task.view", not_after: 1 }] } as const;
  return {
    unchangedAll: [record(log => checkRevisionRights(observe(all, log), observe(all, log),
      { isApproved: () => { throw Error("нет id"); } }))],
    ownerConflicts: ownerConflicts(),
    revisionsAtLimits: [0, 1, Number.MAX_SAFE_INTEGER].map(new_rev => record(log => isStoredResult(observe({
      status: "accepted_pending", entity_refs: [], event_id: "e", new_rev,
    }, log)))),
    revisionConflicts: revisionConflicts(), storedConflicts: storedConflicts(),
    expiry: [0, 1, 2, Number.MAX_SAFE_INTEGER].map(now =>
      guardCase({ ...input, action: "task.view", now, snapshot: { ...snapshot, layers: { ...layers, task } } })),
    subjects: subjects(), grants: grants(), conflicts: conflicts(),
    approvals: ["review.verify", "owner.rotate", "owner.recover.request"].flatMap(approvals),
    separation: separation(), review: reviews("review.verify"), acceptance: reviews("acceptance.record"),
    assurance: assurance(), revisions: revisions(), scopes: scopes(), stored: stored(),
    malformed: [null, 0, {}, { status: "ok", entity_refs: [], event_id: 0 }].map(v => record(log => isStoredResult(observe(v, log)))),
  };
}

it("QD-03 — порядок проверок, отказы и результаты совпадают с базой", () => {
  for (const [group, rows] of Object.entries(cases())) {
    const expected = golden[group as keyof typeof golden];
    expect(rows.length, group).toBe(expected.length);
    rows.forEach((row, i) => {
      const key = group + "/" + i;
      expect(row, key).toStrictEqual(expected[i]);
      expect(JSON.stringify(row), key).toBe(JSON.stringify(expected[i]));
    });
  }
});

it("QD-03 — приёмка владельца использует проверенную среду, конфликт авторства предшествует подтверждению", () => {
  expect(check(input)).toMatchObject({ allowed: true, permission: { independence: "guaranteed", env_mode: "G" } });
  expect(check({ ...input, ownerProofVerified: false, snapshot: { ...snapshot, facts: { resultAuthors: [{ actor_id: "x" }] } } }))
    .toEqual({ allowed: false, code: "separation_violation" });
});
