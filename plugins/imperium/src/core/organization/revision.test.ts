import { describe, expect, it } from "vitest";
import {
  checkDelegation, editRevision, pinRevision, publishRevision, restoreRevision, restoreValidated, reviseRevision, saveDraft, validateDraft,
  widenedRights, type AgentProfileRevision,
} from "./revision.ts";
import { NODE_CATALOG, approvalFor, profileAt, setIn, validRevisionRaw } from "./fixtures.ts";

type Raw = Record<string, unknown>;
const paths = (issues: readonly { path: string }[] | undefined): string[] => (issues ?? []).map((i) => i.path);

/** Проверка черновика; падает, если ревизия не проходит — тесты строят только валидные базы. */
function validate(raw: Raw): AgentProfileRevision {
  const v = validateDraft(raw, NODE_CATALOG);
  if (!v.ok) throw new Error(`fixture invalid: ${JSON.stringify(v.error.issues)}`);
  return v.value;
}

/** Первая публикация (rev_no 1): сравнение с пустым набором, поэтому нужно подтверждение, привязанное к ревизии. */
function publishFirst(mutate: (raw: Raw) => void = () => {}): AgentProfileRevision {
  const raw = validRevisionRaw();
  mutate(raw);
  const v = validate(raw);
  const p = publishRevision(v, { profile: profileAt(null, v.profile_id), approval: approvalFor(v) });
  if (!p.ok) throw new Error(`fixture not published: ${p.error.code}`);
  return p.value;
}

/** Черновик rev_no 2 поверх `base` с правкой `mutate`; сама ревизия проходит проверку. */
function nextFrom(base: AgentProfileRevision, mutate: (raw: Raw) => void = () => {}): AgentProfileRevision {
  const raw = validRevisionRaw();
  raw.id = "rev-02";
  raw.rev_no = 2;
  raw.supersedes_rev = base.id;
  mutate(raw);
  return validate(raw);
}

/** Обычный вход публикации второй ревизии: профиль из хранилища указывает на `previous`. */
const on = (previous: AgentProfileRevision) => ({ profile: profileAt(previous.id), previous });
const first = { profile: profileAt(null) };

const codeOf = (r: { ok: boolean; error?: { code: string } }): string | undefined => (r.ok ? undefined : r.error?.code);
const widenedOf = (r: { ok: boolean; error?: { widened?: readonly string[] } }): unknown => (r.ok ? undefined : r.error?.widened);

describe("organization: черновик и валидация ревизии (C-PRF-1, R27)", () => {
  it("черновик с пустым model_id сохраняется: draft_saved=true, не проверен, путь model.model_id", () => {
    const r = saveDraft(setIn(validRevisionRaw(), "model.model_id", ""), NODE_CATALOG);
    expect(r.draft_saved).toBe(true);
    expect(r.state).toBe("draft");
    expect(r.verified).toBe(false);
    expect(paths(r.issues)).toEqual(["model.model_id"]);
  });

  it("валидный черновик сохраняется без ошибок, но всё равно не проверен", () => {
    const r = saveDraft(validRevisionRaw(), NODE_CATALOG);
    expect(r.issues).toEqual([]);
    expect(r.verified).toBe(false);
  });

  it("validateDraft возвращает validation_failed с путями полей", () => {
    const raw = setIn(validRevisionRaw(), "model.fallbacks", [
      { provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true },
    ]);
    const r = validateDraft(raw, NODE_CATALOG);
    expect(codeOf(r)).toBe("validation_failed");
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["model.fallbacks.0.confirmed"]);
  });

  it("неизвестный reasoning → model.reasoning_level", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "model.reasoning_level", "extreme"), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["model.reasoning_level"]);
  });

  it("alias вне каталога узла → model_unavailable на model.model_id, без подмены модели", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "model.model_id", "claude-sonnet-latest"), NODE_CATALOG);
    expect(r.ok ? [] : r.error.issues).toEqual([expect.objectContaining({ path: "model.model_id", code: "model_unavailable" })]);
  });

  it("роль без области проектов → role.project_scope", () => {
    const raw = validRevisionRaw();
    delete (raw.role as Raw).project_scope;
    const r = validateDraft(raw, NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["role.project_scope"]);
  });

  it("роль без обязанностей (пустой duties) → role.duties", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "role.duties", []), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["role.duties"]);
  });

  it("cannot_accept_own_work=false → role.independence.cannot_accept_own_work (константа)", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "role.independence.cannot_accept_own_work", false), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["role.independence.cannot_accept_own_work"]);
  });

  it("секция инструкций без origin отклоняется с путём instructions.sections.0.origin", () => {
    const raw = validRevisionRaw();
    delete ((raw.instructions as Raw).sections as Raw[])[0].origin;
    const r = validateDraft(raw, NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["instructions.sections.0.origin"]);
  });

  it("write_scope вне проекта (абсолютный, выход через .., домашний ~/.ssh) отклоняется по каждому элементу", () => {
    const raw = setIn(validRevisionRaw(), "execution.write_scope", ["/etc/hosts", "../other-project", "~/.ssh", "~"]);
    const r = validateDraft(raw, NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual([
      "execution.write_scope.0", "execution.write_scope.1", "execution.write_scope.2", "execution.write_scope.3",
    ]);
  });

  it("сеть «всё» без политики отклоняется с путём execution.network.policy_ref", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "execution.network", { mode: "all" }), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["execution.network.policy_ref"]);
  });

  it("parallelism.per_profile = 0 отклоняется (обязателен и ≥ 1)", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "execution.parallelism.per_profile", 0), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["execution.parallelism.per_profile"]);
  });

  it("inherit_other_project_history=true отклоняется (константа false)", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "knowledge.inherit_other_project_history", true), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["knowledge.inherit_other_project_history"]);
  });

  it("пустые правила остановки и отсутствие бюджета отклоняются", () => {
    const raw = setIn(validRevisionRaw(), "authority.stop_rules", []);
    setIn(raw, "authority.budget", {});
    const r = validateDraft(raw, NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues).sort()).toEqual(["authority.budget.wall_ms", "authority.stop_rules"]);
  });

  it("неизвестное действие прав (не из словаря P3B-02) → authority.permissions.0.action", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "authority.permissions", [{ action: "root" }]), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["authority.permissions.0.action"]);
  });

  it("первая ревизия с supersedes_rev → supersedes_rev; вторая без ссылки → supersedes_rev", () => {
    const r = validateDraft(setIn(validRevisionRaw(), "supersedes_rev", "rev-00"), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["supersedes_rev"]);
    const second = validateDraft(setIn(validRevisionRaw(), "rev_no", 2), NODE_CATALOG);
    expect(second.ok ? [] : paths(second.error.issues)).toEqual(["supersedes_rev"]);
  });

  it("вход проверки в состоянии published или validated отклоняется: путь state", () => {
    for (const state of ["published", "validated", "archived"]) {
      const r = validateDraft(setIn(validRevisionRaw(), "state", state), NODE_CATALOG);
      expect(r.ok ? [] : paths(r.error.issues)).toEqual(["state"]);
    }
  });

  it("валидная ревизия → state validated", () => {
    expect(validate(validRevisionRaw()).state).toBe("validated");
  });
});

describe("organization: публикация, состояние validated и неизменяемость (C-PRF-1, A77)", () => {
  it("публикация из draft (без validate) → transition_denied", () => {
    const draft = saveDraft(validRevisionRaw(), NODE_CATALOG).draft as never;
    expect(codeOf(publishRevision(draft, first))).toBe("transition_denied");
  });

  it("объект с state validated, не созданный проверкой → revision_not_validated", () => {
    const forged = { ...validRevisionRaw(), state: "validated" } as never;
    expect(codeOf(publishRevision(forged, first))).toBe("revision_not_validated");
  });

  it("копия проверенной ревизии (spread) не публикуется без проверки: revision_not_validated", () => {
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision({ ...v }, { ...first, approval: approvalFor(v) }))).toBe("revision_not_validated");
  });

  it("публикация validated → state published, rev_no 1, content_hash — 64 hex", () => {
    const rev = publishFirst();
    expect(rev.state).toBe("published");
    expect(rev.rev_no).toBe(1);
    expect(rev.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("опубликованная ревизия заморожена: прямая правка её массива прав падает", () => {
    const rev = publishFirst();
    expect(Object.isFrozen(rev.authority.permissions)).toBe(true);
    expect(() => (rev.authority.permissions as unknown[]).push({ action: "review.verify" })).toThrow(TypeError);
    expect(rev.authority.permissions).toHaveLength(1);
  });

  it("правка опубликованной ревизии → immutable_revision", () => {
    expect(codeOf(editRevision(publishFirst(), { role: { purpose: "Другая цель" } }))).toBe("immutable_revision");
  });

  it("новая ревизия с id опубликованной → immutable_revision (тот же id нельзя)", () => {
    const base = publishFirst();
    expect(codeOf(reviseRevision(base, validRevisionRaw(), "rev-01"))).toBe("immutable_revision");
  });

  it("изменение создаёт ревизию rev_no 2, ссылку на прежнюю; исходная не меняется", () => {
    const base = publishFirst();
    const before = structuredClone(base);
    const next = reviseRevision(base, validRevisionRaw(), "rev-02");
    expect(next.ok && next.value).toMatchObject({ id: "rev-02", rev_no: 2, supersedes_rev: "rev-01", state: "draft" });
    expect(base).toEqual(before);
  });

  it("правка черновика вложенным массивом не меняет опубликованную ревизию", () => {
    const base = publishFirst();
    const draft = reviseRevision(base, validRevisionRaw(), "rev-02");
    if (!draft.ok) throw new Error("revise failed");
    ((draft.value.authority as Raw).permissions as unknown[]).push({ action: "review.verify" });
    expect(base.authority.permissions).toEqual([{ action: "result.report" }]);
  });

  it("правка копии validated вложенным массивом не меняет проверенную ревизию", () => {
    const v = validate(validRevisionRaw());
    const copy = editRevision(v, {});
    if (!copy.ok) throw new Error("edit failed");
    (copy.value.authority.permissions as { action: string }[]).push({ action: "review.verify" });
    expect(v.authority.permissions).toEqual([{ action: "result.report" }]);
  });

  it("активная попытка хранит profile_revision_id прежней ревизии после публикации новой", () => {
    const rev1 = publishFirst();
    const pin = pinRevision(rev1);
    const rev2 = publishRevision(nextFrom(rev1), on(rev1));
    expect(rev2.ok).toBe(true);
    expect(pin).toEqual({ profile_id: "prof-01", profile_revision_id: "rev-01", rev_no: 1, content_hash: rev1.content_hash });
  });
});

describe("organization: связь с предыдущей опубликованной ревизией (H-1)", () => {
  it("rev_no 2 без previous → previous_mismatch (сравнивать не с чем — отказ)", () => {
    expect(codeOf(publishRevision(nextFrom(publishFirst()), { profile: profileAt("rev-01") }))).toBe("previous_mismatch");
  });

  it("rev_no 1 с previous → previous_mismatch", () => {
    const published = publishFirst();
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision(v, { ...first, previous: published, approval: approvalFor(v) }))).toBe("previous_mismatch");
  });

  it("previous другого профиля (широкий чужой черновик) → previous_mismatch", () => {
    const foreign = publishFirst((raw) => {
      raw.profile_id = "prof-99";
      setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]);
    });
    expect(codeOf(publishRevision(nextFrom(publishFirst()), { profile: profileAt("rev-01"), previous: foreign }))).toBe("previous_mismatch");
  });

  it("сама публикуемая ревизия как previous (не опубликована) → previous_mismatch", () => {
    const next = nextFrom(publishFirst());
    expect(codeOf(publishRevision(next, { profile: profileAt("rev-02"), previous: next }))).toBe("previous_mismatch");
  });

  it("supersedes_rev не совпадает с previous.id → previous_mismatch", () => {
    const base = publishFirst();
    const next = nextFrom(base, (raw) => { raw.supersedes_rev = "rev-07"; });
    expect(codeOf(publishRevision(next, on(base)))).toBe("previous_mismatch");
  });

  it("rev_no не на единицу больше previous → previous_mismatch", () => {
    const base = publishFirst();
    const next = nextFrom(base, (raw) => { raw.rev_no = 3; });
    expect(codeOf(publishRevision(next, on(base)))).toBe("previous_mismatch");
  });

  it("цепочка rev 1 → rev 2 без расширения с верным previous публикуется без решения", () => {
    const base = publishFirst();
    expect(publishRevision(nextFrom(base), on(base)).ok).toBe(true);
  });
});

describe("organization: решение grant.expand привязано к ревизии (A2, ADR-0006 §5)", () => {
  it("первая публикация с правами без решения → grant_expand_required, перечень прав", () => {
    const v = validate(validRevisionRaw());
    const r = publishRevision(v, first);
    expect(codeOf(r)).toBe("grant_expand_required");
    expect(widenedOf(r)).toContain("permission:result.report");
  });

  it("решение на другую ревизию (revision_id) → отказ", () => {
    const base = publishFirst();
    const next = nextFrom(base, (raw) => setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]));
    const wrong = { ...approvalFor(next), revision_id: "rev-99" };
    expect(codeOf(publishRevision(next, { ...on(base), approval: wrong }))).toBe("grant_expand_required");
  });

  it("решение с хешем другого содержимого → отказ", () => {
    const next = nextFrom(publishFirst(), (raw) => { setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]); });
    const base = publishFirst();
    const stale = { ...approvalFor(next), content_hash: "0".repeat(64) };
    expect(codeOf(publishRevision(next, { ...on(base), approval: stale }))).toBe("grant_expand_required");
  });

  it("решение, не проверенное владельцем (verified=false), → отказ", () => {
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision(v, { ...first, approval: { ...approvalFor(v), verified: false } }))).toBe("grant_expand_required");
  });

  it("пустой id решения → отказ", () => {
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision(v, { ...first, approval: { ...approvalFor(v), id: "  " } }))).toBe("grant_expand_required");
  });

  it("решение, привязанное к этой ревизии, → публикация", () => {
    const v = validate(validRevisionRaw());
    expect(publishRevision(v, { ...first, approval: approvalFor(v) }).ok).toBe(true);
  });

  it("сужение прав (разрешение снято) не требует решения", () => {
    const base = publishFirst();
    expect(publishRevision(nextFrom(base, (raw) => setIn(raw, "authority.permissions", [])), on(base)).ok).toBe(true);
  });
});

/** Каждый вид прав: литерал мутации → литеральный перечень расширения; без решения отказ, с решением ревизии — успех. */
describe("organization: расширение каждого вида прав без решения отказ, с решением успех", () => {
  type Case = { kind: string; base?: (raw: Raw) => void; mutate: (raw: Raw) => void; widened: string[] };
  const CASES: Case[] = [
    { kind: "разрешение (permission)", mutate: (r) => setIn(r, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]), widened: ["permission:review.verify"] },
    { kind: "skill", mutate: (r) => setIn(r, "skills", ["skill-x"]), widened: ["skill:skill-x"] },
    { kind: "MCP-грант", mutate: (r) => setIn(r, "mcp", { grants: ["grant-x"] }), widened: ["mcp:grant-x"] },
    { kind: "узел исполнения", mutate: (r) => setIn(r, "execution.allowed_nodes", ["node-1", "node-2"]), widened: ["node:node-2"] },
    { kind: "хост", mutate: (r) => setIn(r, "execution.hosts", ["host-1", "host-2"]), widened: ["host:host-2"] },
    { kind: "команда", mutate: (r) => setIn(r, "execution.commands", ["git"]), widened: ["command:git"] },
    { kind: "путь записи", mutate: (r) => setIn(r, "execution.write_scope", ["src/feature", "src/other"]), widened: ["write:src/other"] },
    { kind: "операция приёмки", mutate: (r) => setIn(r, "authority.accept_ops", ["accept.review"]), widened: ["accept:accept.review"] },
    { kind: "знание организации", mutate: (r) => setIn(r, "knowledge.scopes", [{ kind: "project", ref: "proj-a" }, { kind: "org", ref: "org-1" }]), widened: ["knowledge:org:org-1"] },
    { kind: "сеть «всё»", mutate: (r) => setIn(r, "execution.network", { mode: "all", policy_ref: "pol-1" }), widened: ["net.policy:pol-1", "net:*"] },
    { kind: "сеть: новый хост allowlist", mutate: (r) => setIn(r, "execution.network", { mode: "allowlist", hosts: ["api.example.org"] }), widened: ["net:api.example.org"] },
    { kind: "создание задач", mutate: (r) => setIn(r, "authority.delegation", { max_depth: 1, max_children: 2, create_tasks: true }), widened: ["flag:create_tasks"] },
    { kind: "область проектов: все", mutate: (r) => setIn(r, "role.project_scope", { mode: "all" }), widened: ["project:*"] },
    { kind: "область проектов: новый проект", mutate: (r) => setIn(r, "role.project_scope", { mode: "listed", project_ids: ["proj-a", "proj-b"] }), widened: ["project:proj-b"] },
    { kind: "workspace", mutate: (r) => setIn(r, "execution.workspace", "project_checkout"), widened: ["workspace:project_checkout"] },
    {
      kind: "изоляция: снижение профиля",
      base: (r) => setIn(r, "isolation", { requires_enforced: true, profile: "enforced" }),
      mutate: (r) => setIn(r, "isolation", { requires_enforced: true, profile: "advisory" }),
      widened: ["isolation:profile:advisory"],
    },
    {
      kind: "согласования: снятие",
      base: (r) => setIn(r, "authority.approvals", ["appr-1"]),
      mutate: (r) => setIn(r, "authority.approvals", []),
      widened: ["approvals:-appr-1"],
    },
    {
      kind: "правило остановки: замена",
      mutate: (r) => setIn(r, "authority.stop_rules", [{ id: "stop-other", when: "time" }]),
      widened: ["stop_rules:-stop-budget"],
    },
    { kind: "бюджет: рост лимита", mutate: (r) => setIn(r, "authority.budget", { wall_ms: 7200000 }), widened: ["limit:budget.wall_ms"] },
    {
      kind: "бюджет: снятый лимит токенов",
      base: (r) => setIn(r, "authority.budget", { wall_ms: 3600000, tokens: 1000 }),
      mutate: (r) => setIn(r, "authority.budget", { wall_ms: 3600000 }),
      widened: ["limit:budget.tokens"],
    },
    { kind: "таймаут вызова: рост", mutate: (r) => setIn(r, "execution.timeouts", { per_call_ms: 120000, per_attempt_ms: 600000 }), widened: ["limit:timeouts.per_call_ms"] },
    { kind: "reasoning", mutate: (r) => setIn(r, "model.reasoning_level", "low"), widened: ["model.reasoning:low"] },
    { kind: "параметры сессии", mutate: (r) => setIn(r, "model.session_params", { temperature: 0.5 }), widened: ['model.session:{"temperature":0.5}'] },
    { kind: "dev_policy", mutate: (r) => setIn(r, "model.dev_policy", "imperium_dev_scheme"), widened: ["model.dev_policy:imperium_dev_scheme"] },
    { kind: "основная модель", mutate: (r) => setIn(r, "model.model_id", "claude-opus-5-6"), widened: ["model:anthropic:claude-opus-5-6"] },
    { kind: "fallback модели", mutate: (r) => setIn(r, "model.fallbacks", [{ provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true, confirmed: true }]), widened: ["model:anthropic:claude-haiku-5-5"] },
    { kind: "change_requirements", mutate: (r) => setIn(r, "authority.change_requirements", "apply"), widened: ["change_requirements:apply"] },
    { kind: "reviewer_of", mutate: (r) => setIn(r, "role.independence.reviewer_of", ["mechanicus"]), widened: ["reviewer_of:mechanicus"] },
    { kind: "команда ведомства (role.teams)", mutate: (r) => setIn(r, "role.teams", ["team-1"]), widened: ["team:team-1"] },
    { kind: "хосты опустошены (смысл пустого списка не задан)", mutate: (r) => setIn(r, "execution.hosts", []), widened: ["hosts:empty"] },
    { kind: "хост вместо пустого списка", base: (r) => setIn(r, "execution.hosts", []), mutate: (r) => setIn(r, "execution.hosts", ["host-1"]), widened: ["host:host-1"] },
    { kind: "env_kind задан", mutate: (r) => setIn(r, "execution.env_kind", "vm"), widened: ["env:vm"] },
    { kind: "env_kind заменён", base: (r) => setIn(r, "execution.env_kind", "vm"), mutate: (r) => setIn(r, "execution.env_kind", "host"), widened: ["env:-vm", "env:host"] },
    { kind: "env_kind снят", base: (r) => setIn(r, "execution.env_kind", "vm"), mutate: () => {}, widened: ["env:-vm"] },
    { kind: "ограничение инструкций снято", base: (r) => setIn(r, "instructions.constraints", ["no-push"]), mutate: () => {}, widened: ["constraints:-no-push"] },
    { kind: "workspace temp → worktree", base: (r) => setIn(r, "execution.workspace", "temp"), mutate: () => {}, widened: ["workspace:worktree"] },
    { kind: "изоляция: снято требование", base: (r) => setIn(r, "isolation", { requires_enforced: true, profile: "advisory" }), mutate: () => {}, widened: ["isolation:requires_enforced:false"] },
    { kind: "доставка: either вместо одной", base: (r) => setIn(r, "delivery.mcp", "native_gateway"), mutate: () => {}, widened: ["delivery:either"] },
    { kind: "доставка: другая из двух", base: (r) => setIn(r, "delivery.mcp", "native_gateway"), mutate: (r) => setIn(r, "delivery.mcp", "proxy_tools"), widened: ["delivery:proxy_tools"] },
    { kind: "путь записи: родительский каталог", mutate: (r) => setIn(r, "execution.write_scope", ["src"]), widened: ["write:src"] },
    { kind: "путь записи: общий префикс имени", base: (r) => setIn(r, "execution.write_scope", ["src/feat"]), mutate: () => {}, widened: ["write:src/feature"] },
    { kind: "путь записи: под шаблоном", base: (r) => setIn(r, "execution.write_scope", ["src/*"]), mutate: (r) => setIn(r, "execution.write_scope", ["src/*/deep"]), widened: ["write:src/*/deep"] },
    {
      kind: "сеть: другая политика при «всё»",
      base: (r) => setIn(r, "execution.network", { mode: "all", policy_ref: "pol-1" }),
      mutate: (r) => setIn(r, "execution.network", { mode: "all", policy_ref: "pol-2" }),
      widened: ["net.policy:pol-2"],
    },
    { kind: "лимит budget.cost: рост", base: (r) => setIn(r, "authority.budget.cost", 10), mutate: (r) => setIn(r, "authority.budget.cost", 20), widened: ["limit:budget.cost"] },
    { kind: "лимит budget.cost: снят", base: (r) => setIn(r, "authority.budget.cost", 10), mutate: () => {}, widened: ["limit:budget.cost"] },
    { kind: "лимит delegation.max_depth", mutate: (r) => setIn(r, "authority.delegation.max_depth", 2), widened: ["limit:delegation.max_depth"] },
    { kind: "лимит delegation.max_children", mutate: (r) => setIn(r, "authority.delegation.max_children", 3), widened: ["limit:delegation.max_children"] },
    { kind: "лимит timeouts.per_attempt_ms", mutate: (r) => setIn(r, "execution.timeouts.per_attempt_ms", 900000), widened: ["limit:timeouts.per_attempt_ms"] },
    { kind: "лимит parallelism.per_profile", mutate: (r) => setIn(r, "execution.parallelism.per_profile", 2), widened: ["limit:parallelism.per_profile"] },
    { kind: "лимит parallelism.per_campaign", mutate: (r) => setIn(r, "execution.parallelism.per_campaign", 2), widened: ["limit:parallelism.per_campaign"] },
    { kind: "лимит knowledge.addressable_read_bytes", mutate: (r) => setIn(r, "knowledge.limits.addressable_read_bytes", 2000), widened: ["limit:knowledge.addressable_read_bytes"] },
    { kind: "лимит knowledge.brief_chars", mutate: (r) => setIn(r, "knowledge.limits.brief_chars", 900), widened: ["limit:knowledge.brief_chars"] },
  ];

  for (const c of CASES) {
    it(`${c.kind}: без решения → grant_expand_required [${c.widened.join(", ")}]`, () => {
      const base = publishFirst(c.base);
      const next = nextFrom(base, c.mutate);
      const r = publishRevision(next, on(base));
      expect(codeOf(r)).toBe("grant_expand_required");
      expect(widenedOf(r)).toEqual(c.widened);
    });

    it(`${c.kind}: с решением на эту ревизию → опубликована`, () => {
      const base = publishFirst(c.base);
      const next = nextFrom(base, c.mutate);
      expect(publishRevision(next, { ...on(base), approval: approvalFor(next) }).ok).toBe(true);
    });
  }

  it("сужение: убран путь записи, снижен бюджет, добавлено согласование и правило остановки — без решения", () => {
    const base = publishFirst((raw) => {
      setIn(raw, "authority.budget", { wall_ms: 3600000 });
      setIn(raw, "authority.approvals", []);
    });
    const next = nextFrom(base, (raw) => {
      setIn(raw, "execution.write_scope", []);
      setIn(raw, "authority.budget", { wall_ms: 1800000 });
      setIn(raw, "authority.approvals", ["appr-2"]);
      setIn(raw, "authority.stop_rules", [{ id: "stop-budget", when: "budget_exhausted" }, { id: "stop-time", when: "time" }]);
    });
    expect(publishRevision(next, on(base)).ok).toBe(true);
  });

  it("первая публикация: без решения расширение перечисляет все права, включая write и проект", () => {
    const r = publishRevision(validate(validRevisionRaw()), first);
    expect(widenedOf(r)).toEqual([
      "change_requirements:propose",
      "delivery:either",
      "host:host-1",
      "isolation:profile:advisory",
      "isolation:requires_enforced:false",
      "knowledge:project:proj-a",
      "model.reasoning:medium",
      "model.session:{}",
      "model:anthropic:claude-sonnet-5-5",
      "node:node-1",
      "permission:result.report",
      "project:proj-a",
      "workspace:worktree",
      "write:src/feature",
    ]);
  });
});

describe("organization: глубина делегирования (authority.delegation)", () => {
  it("глубина 2 при max_depth 1 отклоняется: delegation_depth_exceeded", () => {
    expect(codeOf(checkDelegation(publishFirst(), 2))).toBe("delegation_depth_exceeded");
  });

  it("глубина, равная max_depth, допустима", () => {
    expect(checkDelegation(publishFirst(), 1).ok).toBe(true);
  });
});

/** Сужение прав: литерал правки предыдущей и новой ревизии; расширения нет, решение не требуется. */
describe("organization: сужение прав не требует решения", () => {
  type Narrow = { kind: string; base: (raw: Raw) => void; mutate: (raw: Raw) => void };
  const set = (path: string, value: unknown) => (raw: Raw) => void setIn(raw, path, value);
  const keep = () => {};
  const net = (network: unknown) => set("execution.network", network);
  const all = { mode: "all", policy_ref: "pol-1" };
  const list = (...hosts: string[]) => ({ mode: "allowlist", hosts });
  const haiku = { provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true, confirmed: true };
  const NARROWING: Narrow[] = [
    { kind: "изоляция включена", base: keep, mutate: set("isolation", { requires_enforced: true, profile: "enforced" }) },
    { kind: "change_requirements propose → forbid", base: keep, mutate: set("authority.change_requirements", "forbid") },
    { kind: "change_requirements apply → propose", base: set("authority.change_requirements", "apply"), mutate: keep },
    { kind: "проекты: все → один", base: set("role.project_scope", { mode: "all" }), mutate: keep },
    { kind: "workspace project_checkout → worktree", base: set("execution.workspace", "project_checkout"), mutate: keep },
    { kind: "workspace worktree → temp", base: keep, mutate: set("execution.workspace", "temp") },
    { kind: "сеть: «всё» → allowlist", base: net(all), mutate: net(list("api.example.org")) },
    { kind: "сеть: «всё» → нет", base: net(all), mutate: keep },
    { kind: "сеть: убран хост", base: net(list("a.example.org", "b.example.org")), mutate: net(list("a.example.org")) },
    { kind: "доставка either → одна", base: keep, mutate: set("delivery.mcp", "native_gateway") },
    { kind: "путь записи: подкаталог разрешённого", base: set("execution.write_scope", ["src/"]), mutate: keep },
    { kind: "путь записи: внутри всего проекта", base: set("execution.write_scope", ["."]), mutate: keep },
    { kind: "dev_policy снят", base: set("model.dev_policy", "imperium_dev_scheme"), mutate: keep },
    { kind: "fallback убран", base: set("model.fallbacks", [haiku]), mutate: keep },
    { kind: "основной стала разрешённая fallback-модель", base: set("model.fallbacks", [haiku]), mutate: set("model.model_id", "claude-haiku-5-5") },
    { kind: "reviewer_of убран", base: set("role.independence.reviewer_of", ["mechanicus"]), mutate: keep },
    { kind: "команда ведомства убрана", base: set("role.teams", ["team-1"]), mutate: keep },
    { kind: "ограничение инструкций добавлено", base: keep, mutate: set("instructions.constraints", ["no-push"]) },
    { kind: "создание задач отключено", base: set("authority.delegation.create_tasks", true), mutate: keep },
    { kind: "лимит токенов добавлен", base: keep, mutate: set("authority.budget.tokens", 1000) },
    { kind: "budget.wall_ms ниже", base: keep, mutate: set("authority.budget.wall_ms", 1000) },
    { kind: "budget.tokens ниже", base: set("authority.budget.tokens", 1000), mutate: set("authority.budget.tokens", 500) },
    { kind: "budget.cost ниже", base: set("authority.budget.cost", 10), mutate: set("authority.budget.cost", 5) },
    { kind: "max_depth ниже", base: keep, mutate: set("authority.delegation.max_depth", 0) },
    { kind: "max_children ниже", base: keep, mutate: set("authority.delegation.max_children", 1) },
    { kind: "per_call_ms ниже", base: keep, mutate: set("execution.timeouts.per_call_ms", 1000) },
    { kind: "per_attempt_ms ниже", base: keep, mutate: set("execution.timeouts.per_attempt_ms", 1000) },
    { kind: "per_profile ниже", base: set("execution.parallelism.per_profile", 2), mutate: keep },
    { kind: "per_campaign ниже", base: set("execution.parallelism.per_campaign", 2), mutate: keep },
    { kind: "addressable_read_bytes ниже", base: keep, mutate: set("knowledge.limits.addressable_read_bytes", 10) },
    { kind: "brief_chars ниже", base: keep, mutate: set("knowledge.limits.brief_chars", 10) },
  ];

  for (const c of NARROWING) {
    it(`${c.kind}: расширения нет, публикуется без решения`, () => {
      const base = publishFirst(c.base);
      const next = nextFrom(base, c.mutate);
      expect(widenedRights(base, next)).toEqual([]);
      expect(publishRevision(next, on(base)).ok).toBe(true);
    });
  }
});

describe("organization: предыдущая ревизия — только настоящая и действующая", () => {
  const wider = (raw: Raw) => void setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]);

  it("объект state published, собранный вручную, не скрывает расширение: previous_mismatch", () => {
    const next = nextFrom(publishFirst(), wider);
    const forged = validRevisionRaw();
    wider(forged);
    forged.state = "published";
    expect(codeOf(publishRevision(next, on(forged as unknown as AgentProfileRevision)))).toBe("previous_mismatch");
  });

  it("копия ревизии 1 с дописанными правами и старым хешем → previous_mismatch", () => {
    const base = publishFirst();
    const tampered = structuredClone(base);
    (tampered.authority.permissions as { action: string }[]).push({ action: "review.verify" });
    expect(codeOf(publishRevision(nextFrom(base, wider), on(tampered)))).toBe("previous_mismatch");
  });

  it("точная копия опубликованной, прочитанная мимо restoreRevision, → previous_mismatch", () => {
    const base = publishFirst();
    expect(codeOf(publishRevision(nextFrom(base), on({ ...base })))).toBe("previous_mismatch");
  });

  it("заменённая ревизия 1 как previous, когда действует rev-02 → previous_mismatch", () => {
    const base = publishFirst();
    expect(codeOf(publishRevision(nextFrom(base), { profile: profileAt("rev-02"), previous: base }))).toBe("previous_mismatch");
  });

  it("rev_no 1 при уже опубликованной ревизии профиля → previous_mismatch", () => {
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision(v, { profile: profileAt("rev-07"), approval: approvalFor(v) }))).toBe("previous_mismatch");
  });

  it("ревизия не этого профиля → profile_mismatch", () => {
    const v = validate(validRevisionRaw());
    expect(codeOf(publishRevision(v, { profile: profileAt(null, "prof-02"), approval: approvalFor(v) }))).toBe("profile_mismatch");
  });

  it("вторая ревизия под id действующей не публикуется: previous_mismatch", () => {
    const base = publishFirst();
    expect(codeOf(publishRevision(nextFrom(base, (raw) => void (raw.id = "rev-01")), on(base)))).toBe("previous_mismatch");
  });

  it("прочитанная из хранилища опубликованная ревизия годится как previous", () => {
    const base = publishFirst();
    const body = JSON.parse(JSON.stringify(base)) as unknown;
    const stored = restoreRevision(body, { state: "published", content_hash: base.content_hash as string });
    if (!stored.ok) throw new Error(stored.error.code);
    expect(publishRevision(nextFrom(base), on(stored.value)).ok).toBe(true);
  });
});

describe("organization: content_hash пишется при каждом сохранении и сверяется при чтении", () => {
  const HEX64 = /^[0-9a-f]{64}$/;

  it("черновик с ошибками получает хеш; другое тело — другой хеш, то же тело под другим id — тот же", () => {
    const a = saveDraft(setIn(validRevisionRaw(), "model.model_id", ""), NODE_CATALOG).draft;
    const b = saveDraft(setIn(validRevisionRaw(), "model.model_id", "x"), NODE_CATALOG).draft;
    const c = saveDraft(setIn(setIn(validRevisionRaw(), "model.model_id", ""), "id", "rev-77"), NODE_CATALOG).draft;
    expect(a.content_hash).toMatch(HEX64);
    expect(b.content_hash).not.toBe(a.content_hash);
    expect(c.content_hash).toBe(a.content_hash);
  });

  it("правленый черновик со старым хешем сохраняется без ошибки по хешу и получает новый", () => {
    const saved = saveDraft(validRevisionRaw(), NODE_CATALOG).draft;
    const again = saveDraft(setIn({ ...saved }, "skills", ["skill-x"]), NODE_CATALOG);
    expect(again.issues).toEqual([]);
    expect(again.draft.content_hash).not.toBe(saved.content_hash);
  });

  it("проверенная ревизия несёт тот же хеш, что сохранённый черновик", () => {
    const saved = saveDraft(validRevisionRaw(), NODE_CATALOG).draft;
    expect(validate(saved).content_hash).toBe(saved.content_hash);
  });

  it("тело черновика не сходится с сохранённым хешем → validation_failed на content_hash", () => {
    const saved = saveDraft(validRevisionRaw(), NODE_CATALOG).draft;
    const r = validateDraft(setIn({ ...saved }, "skills", ["skill-x"]), NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["content_hash"]);
  });

  it("правка и новая ревизия пересчитывают хеш", () => {
    const v = validate(validRevisionRaw());
    const edited = editRevision(v, { skills: ["skill-x"] });
    const next = reviseRevision(publishFirst(), validRevisionRaw(), "rev-02");
    expect(edited.ok && edited.value.content_hash).toMatch(HEX64);
    expect(edited.ok && edited.value.content_hash).not.toBe(v.content_hash);
    expect(next.ok && next.value.content_hash).toMatch(HEX64);
  });

  it("решение, выданное до правки черновика, после неё не подходит", () => {
    const v = validate(validRevisionRaw());
    const edited = editRevision(v, { skills: ["skill-x"] });
    if (!edited.ok) throw new Error("edit");
    const r = publishRevision(validate(edited.value), { ...first, approval: approvalFor(v) });
    expect(codeOf(r)).toBe("grant_expand_required");
  });

  it("чтение: подменённое тело → content_hash_mismatch, черновик этим путём не восстанавливается", () => {
    const base = publishFirst();
    const hash = base.content_hash as string;
    const tampered = setIn(JSON.parse(JSON.stringify(base)) as Raw, "skills", ["skill-x"]);
    expect(codeOf(restoreRevision(tampered, { state: "published", content_hash: hash }))).toBe("content_hash_mismatch");
    expect(codeOf(restoreRevision(base, { state: "draft", content_hash: hash }))).toBe("revision_not_published");
    expect(codeOf(restoreRevision({}, { state: "published", content_hash: hash }))).toBe("validation_failed");
    const archived = restoreRevision(JSON.parse(JSON.stringify(base)), { state: "archived", content_hash: hash });
    expect(archived.ok && [archived.value.state, Object.isFrozen(archived.value.skills)]).toEqual(["archived", true]);
  });
});

describe("organization: значения схемы, задающие права", () => {
  it("allowlist с хостом «всё» (*, 0.0.0.0/0, ::/0) отклоняется: сеть «всё» только через политику", () => {
    for (const host of ["*", "0.0.0.0/0", "::/0"]) {
      const r = validateDraft(setIn(validRevisionRaw(), "execution.network", { mode: "allowlist", hosts: [host] }), NODE_CATALOG);
      expect(r.ok ? [] : paths(r.error.issues)).toEqual(["execution.network.hosts.0"]);
    }
  });

  it("execution.env_kind из schema.md принимается", () => {
    expect(validateDraft(setIn(validRevisionRaw(), "execution.env_kind", "vm"), NODE_CATALOG).ok).toBe(true);
  });
});

describe("organization: чтение проверенной ревизии сверяет хеш (T1135 п.1)", () => {
  /** Что лежит в хранилище между проверкой и решением владельца: тело и колонки строки. */
  const stored = () => {
    const v = validate(validRevisionRaw());
    return { body: JSON.parse(JSON.stringify(v)) as Raw, row: { state: "validated" as const, content_hash: v.content_hash as string } };
  };

  it("перезапуск между проверкой и решением: целая строка читается и публикуется с решением, выданным до него", () => {
    const before = validate(validRevisionRaw());
    const approval = approvalFor(before);
    const read = restoreValidated(JSON.parse(JSON.stringify(before)), { state: "validated", content_hash: before.content_hash as string }, NODE_CATALOG);
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.state).toBe("validated");
    expect(publishRevision(read.value, { ...first, approval }).ok).toBe(true);
  });

  it("подменённые skills в прочитанной строке → content_hash_mismatch", () => {
    const { body, row } = stored();
    expect(codeOf(restoreValidated(setIn(body, "skills", ["skill-x"]), row, NODE_CATALOG))).toBe("content_hash_mismatch");
  });

  it("строка не в состоянии validated этим путём не читается: revision_not_validated", () => {
    const { body, row } = stored();
    for (const state of ["draft", "published", "archived"] as const) {
      expect(codeOf(restoreValidated(body, { ...row, state }, NODE_CATALOG))).toBe("revision_not_validated");
    }
  });

  it("целая строка, модели которой на узле больше нет, не считается проверенной: validation_failed", () => {
    const { body, row } = stored();
    expect(codeOf(restoreValidated(body, row, { ...NODE_CATALOG, models: [] }))).toBe("validation_failed");
  });

  it("editRevision не узаконивает порчу пересчётом: тело не сходится с хешем или хеша нет → content_hash_mismatch", () => {
    const { body, row } = stored();
    const corrupted = { ...setIn(body, "skills", ["skill-x"]), state: row.state, content_hash: row.content_hash };
    expect(codeOf(editRevision(corrupted as unknown as AgentProfileRevision, {}))).toBe("content_hash_mismatch");
    const unhashed = { ...corrupted, content_hash: null };
    expect(codeOf(editRevision(unhashed as unknown as AgentProfileRevision, {}))).toBe("content_hash_mismatch");
  });

  it("архивная ревизия не правится: immutable_revision", () => {
    const base = publishFirst();
    const archived = restoreRevision(JSON.parse(JSON.stringify(base)), { state: "archived", content_hash: base.content_hash as string });
    if (!archived.ok) throw new Error(archived.error.code);
    expect(codeOf(editRevision(archived.value, { skills: ["skill-x"] }))).toBe("immutable_revision");
  });
});

/** Решение привязано к содержимому: выдано на ревизию, после правки любой секции или поля не подходит. */
describe("organization: правка любой секции после решения снимает его", () => {
  const SECTIONS: [string, string, unknown][] = [
    ["role", "role.purpose", "Другое назначение"],
    ["model", "model.reasoning_level", "high"],
    ["instructions", "instructions.sections.0.text", "Другой текст роли"],
    ["skills", "skills", ["skill-x"]],
    ["mcp", "mcp.grants", ["grant-x"]],
    ["knowledge", "knowledge.scopes", [{ kind: "org", ref: "org-1" }]],
    ["execution", "execution.commands", ["git"]],
    ["authority", "authority.permissions", [{ action: "review.verify" }]],
    ["isolation", "isolation.requires_enforced", true],
    ["delivery", "delivery.mcp", "native_gateway"],
  ];

  it.each(SECTIONS)("секция %s", (_section, path, value) => {
    const approved = validate(validRevisionRaw());
    const changed = validate(setIn(validRevisionRaw(), path, value));
    const approval = approvalFor(approved);
    expect(publishRevision(approved, { ...first, approval }).ok).toBe(true);
    expect(codeOf(publishRevision(changed, { ...first, approval }))).toBe("grant_expand_required");
  });

  it("поле profile_id", () => {
    const approved = validate(validRevisionRaw());
    const changed = validate(setIn(validRevisionRaw(), "profile_id", "prof-02"));
    const other = { profile: profileAt(null, "prof-02"), approval: approvalFor(approved) };
    expect(codeOf(publishRevision(changed, other))).toBe("grant_expand_required");
  });

  const wider = (raw: Raw) => void setIn(raw, "authority.permissions", [{ action: "result.report" }, { action: "review.verify" }]);

  it("поле rev_no", () => {
    // Две истории с действующей ревизией rev-01: в одной она первая, в другой вторая. Кандидаты различаются только rev_no.
    const short = publishFirst();
    const root = publishFirst((raw) => void (raw.id = "rev-00"));
    const second = validate({ ...validRevisionRaw(), rev_no: 2, supersedes_rev: "rev-00" });
    const long = publishRevision(second, on(root));
    if (!long.ok) throw new Error(long.error.code);
    const approved = nextFrom(short, wider);
    const changed = nextFrom(long.value, (raw) => { wider(raw); raw.rev_no = 3; });
    const approval = approvalFor(approved);
    expect(publishRevision(approved, { ...on(short), approval }).ok).toBe(true);
    expect(codeOf(publishRevision(changed, { ...on(long.value), approval }))).toBe("grant_expand_required");
  });

  it("поле supersedes_rev", () => {
    const one = publishFirst();
    const other = publishFirst((raw) => void (raw.id = "rev-09"));
    const approved = nextFrom(one, wider);
    const changed = nextFrom(other, wider);
    const approval = approvalFor(approved);
    expect(publishRevision(approved, { ...on(one), approval }).ok).toBe(true);
    expect(codeOf(publishRevision(changed, { ...on(other), approval }))).toBe("grant_expand_required");
  });
});

describe("organization: таймауты обязательны (e)", () => {
  it("ревизия без execution.timeouts отклоняется с путём execution.timeouts", () => {
    const raw = validRevisionRaw();
    delete (raw.execution as Raw).timeouts;
    const r = validateDraft(raw, NODE_CATALOG);
    expect(r.ok ? [] : paths(r.error.issues)).toEqual(["execution.timeouts"]);
  });
});
