// P6A-10b (9), (10): сверка черновика с источником и расширение прав. Перечень первой публикации набран по карточке целиком.
import { describe, expect, it } from "vitest";
import { contentHash, type AgentProfileRevision } from "./revision.ts";
import { appraiseDraft, matchesSource, type StoredDraft } from "./s1-publication.ts";
import { buildS1Revision } from "./s1-revision.ts";

const MODEL = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const OTHER_MODEL = { provider_id: "claude-code", model_id: "claude-opus-5-6" };
const SOURCE = { role: { name: "Исполнитель", permissions: ["task.view", "workspace.write"] }, tools: ["result.report", "task.transition"], hostId: "h1", nodeId: "n1", model: MODEL };
const CATALOG = {
  models: ["claude-code:claude-sonnet-5-6", "claude-code:claude-opus-5-6"], reasoning_levels: [], session_params: [],
  permission_actions: ["task.view", "workspace.write", "result.report", "task.update", "review.request"],
};

const FIRST_WIDENED = [
  "change_requirements:forbid", "delivery:either", "host:h1", "isolation:profile:advisory", "isolation:requires_enforced:false",
  "model.reasoning:default", "model.session:{}", "model:claude-code:claude-sonnet-5-6", "node:n1",
  "permission:result.report", "permission:review.request", "permission:task.update", "permission:task.view", "permission:workspace.write",
  "project:*", "workspace:worktree", "write:.",
];

function draft(over: { id?: string; rev_no?: number; supersedes_rev?: string | null; model?: typeof MODEL; tools?: string[] } = {}): StoredDraft {
  const body = buildS1Revision({
    ...SOURCE, tools: over.tools ?? SOURCE.tools, model: over.model ?? MODEL,
    meta: {
      id: over.id ?? "rv1", profile_id: "pf1", rev_no: over.rev_no ?? 1, supersedes_rev: over.supersedes_rev ?? null,
      created_at: "2026-12-25T00:00:00.000Z", created_by: "owner",
    },
  });
  return { id: body.id, profile_id: "pf1", rev_no: body.rev_no, supersedes_rev: body.supersedes_rev, content_hash: body.content_hash!, body };
}

/** Тело изменено в обход; хэш колонки пересчитан или оставлен. */
function tampered(change: (body: AgentProfileRevision) => void, rehash: boolean): StoredDraft {
  const stored = draft();
  const body = JSON.parse(JSON.stringify(stored.body)) as AgentProfileRevision;
  change(body);
  if (!rehash) return { ...stored, body };
  const hash = contentHash(body);
  return { ...stored, content_hash: hash, body: { ...body, content_hash: hash } };
}

describe("matchesSource", () => {
  it("черновик, собранный из своего источника, совпадает", () => {
    expect(matchesSource(draft(), SOURCE)).toBe(true);
  });

  const changes: [string, (body: AgentProfileRevision) => void][] = [
    ["добавлено действие", (b) => void b.authority.permissions.push({ action: "acceptance.record" })],
    ["добавлена команда", (b) => void b.execution.commands.push("rm")],
    ["добавлен узел", (b) => void b.execution.allowed_nodes.push("n2")],
    ["сеть открыта", (b) => void (b.execution.network = { mode: "all", policy_ref: "p" })],
    ["назначение переписано", (b) => void (b.role.purpose = "иное")],
  ];
  it.each(changes.flatMap(([label, change]) => [[`${label}, хэш пересчитан`, change, true], [`${label}, хэш прежний`, change, false]] as const))(
    "%s — не совпадает", (_label, change, rehash) => {
      expect(matchesSource(tampered(change, rehash), SOURCE)).toBe(false);
    });

  // T1494-rev п. 2: модель берётся из строки источника, а не из проверяемого тела.
  it("модель тела, отличная от модели источника, не совпадает", () => {
    expect(matchesSource(draft({ model: OTHER_MODEL }), SOURCE)).toBe(false);
    expect(matchesSource(draft(), { ...SOURCE, model: OTHER_MODEL })).toBe(false);
    expect(matchesSource(draft(), { ...SOURCE, model: { ...MODEL, provider_id: "codex" } })).toBe(false);
    expect(matchesSource(draft({ model: OTHER_MODEL }), { ...SOURCE, model: OTHER_MODEL })).toBe(true);
  });

  it("иной источник, иной хэш колонки и нечитаемое тело — не совпадает", () => {
    expect(matchesSource(draft(), { ...SOURCE, tools: [] })).toBe(false);
    expect(matchesSource(draft(), { ...SOURCE, hostId: "h2" })).toBe(false);
    expect(matchesSource(draft(), { ...SOURCE, nodeId: "n2" })).toBe(false);
    expect(matchesSource({ ...draft(), content_hash: "0".repeat(64) }, SOURCE)).toBe(false);
    expect(matchesSource({ ...draft(), body: undefined }, SOURCE)).toBe(false);
  });
});

const published = (stored: StoredDraft) => {
  const appraised = appraiseDraft(stored, undefined, { profileId: "pf1", current: null }, CATALOG);
  if (!appraised.ok) throw new Error(appraised.code);
  const done = appraised.publish("cmd-1");
  if (!done.ok) throw new Error(done.code);
  return { state: "published", content_hash: stored.content_hash, body: done.body };
};

describe("appraiseDraft", () => {
  it("первая публикация расширяет всё: перечень отсортирован и равен литералу", () => {
    expect(appraiseDraft(draft(), undefined, { profileId: "pf1", current: null }, CATALOG)).toMatchObject({ ok: true, widened: FIRST_WIDENED });
  });

  it("без решения расширение не публикуется; с решением — тело published с тем же хэшем", () => {
    const appraised = appraiseDraft(draft(), undefined, { profileId: "pf1", current: null }, CATALOG);
    if (!appraised.ok) throw new Error(appraised.code);
    expect(appraised.publish(undefined)).toEqual({ ok: false, code: "grant_expand_required" });
    expect(appraised.publish("cmd-1")).toMatchObject({ ok: true, body: { state: "published", content_hash: draft().content_hash } });
  });

  it("(4) меняется только модель — расширение из её токена, новых действий нет", () => {
    const previous = published(draft());
    const next = draft({ id: "rv2", rev_no: 2, supersedes_rev: "rv1", model: OTHER_MODEL });
    expect(appraiseDraft(next, previous, { profileId: "pf1", current: "rv1" }, CATALOG))
      .toMatchObject({ ok: true, widened: ["model:claude-code:claude-opus-5-6"] });
  });

  it("(5) сужение не расширяет и публикуется без решения", () => {
    const previous = published(draft());
    const narrowed = appraiseDraft(draft({ id: "rv2", rev_no: 2, supersedes_rev: "rv1", tools: ["result.report"] }), previous, { profileId: "pf1", current: "rv1" }, CATALOG);
    if (!narrowed.ok) throw new Error(narrowed.code);
    expect(narrowed.widened).toEqual([]);
    expect(narrowed.publish(undefined)).toMatchObject({ ok: true, body: { state: "published" } });
  });

  it("действующая ревизия, не сходящаяся со своим хэшем, — отказ revision_mismatch", () => {
    const previous = { ...published(draft()), content_hash: "0".repeat(64) };
    expect(appraiseDraft(draft({ id: "rv2", rev_no: 2, supersedes_rev: "rv1" }), previous, { profileId: "pf1", current: "rv1" }, CATALOG))
      .toEqual({ ok: false, code: "revision_mismatch" });
  });

  it("черновик не проходит проверку — validation_failed с отсортированными путями", () => {
    const catalog = { ...CATALOG, models: [], permission_actions: [] };
    expect(appraiseDraft(draft(), undefined, { profileId: "pf1", current: null }, catalog)).toMatchObject({
      ok: false, code: "validation_failed",
      paths: ["authority.permissions.0.action", "authority.permissions.1.action", "authority.permissions.2.action", "authority.permissions.3.action", "authority.permissions.4.action", "model.model_id"],
    });
  });
});
