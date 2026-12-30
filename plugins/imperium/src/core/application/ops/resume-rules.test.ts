// P3B-04c, T996: вычисление причин из сырых данных и проверка формы. Границы и формы — литералы из карточки и data-schema §0a.3.
import { describe, expect, it } from "vitest";
import { resumeReasons } from "./resume-rules.ts";
import { parseResume, type RawResume } from "./resume-source.ts";
import type { TaskRow } from "./shared.ts";

const task: TaskRow = {
  id: "x", title: "t", phase: "ready", availability: "paused", block_reason: "paused_by_owner", priority: 0, rev: 2, created_by: "u",
  campaign_id: "c1", project_id: "p1", parent_id: null, current_assignment_id: "as-x", current_attempt_id: "a",
};
const NOW = 100;

function sample(): RawResume {
  return {
    complete: true, at: NOW, task: "x", project: "p1", campaign: "c1", rev: 2, assignment: "as-x", attempt: "a",
    candidates: [{ id: "worker", assignment: "as-x" }],
    writes: ["src/lib"], occupied: [{ owner: "other", path: "docs" }],
    node: { id: "n", lastSeen: 90, ttl: 11, min: 1, max: 4, drain: "none" },
    controller: { id: "c", role: "controller", until: 101 },
    required: {
      revision: "rev-1", protocol: 2, models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"],
      actions: ["write"], approvals: ["write"], config: ["strict"], auth: ["provider"], context: ["doc@1"],
    },
    available: { models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"], config: ["strict"], context: ["doc@1"] },
    rules: [{ action: "write", effect: "allow" }],
    credentials: [{ id: "provider", until: 101 }],
    pools: [{ id: "main", limit: 10, spent: 8, reserved: 2, complete: true }],
    questions: [{ id: "q", blocks: ["x"], state: "answered" }],
    approvals: [{ task: "x", action: "write", state: "approved" }],
    acceptance: [{ task: "x", rev: 2, state: "accepted" }],
  };
}

const NONE = {
  approval_required: false, decision_pending: false, acceptance_pending: false, no_executor: false, node_unreachable: false,
  node_incompatible: false, node_draining: false, model_unavailable: false, skill_missing: false, mcp_tool_missing: false,
  auth_expired: false, budget_exceeded: false, controller_unavailable: false, policy_denied: false, config_violation: false,
  enforcement_unavailable: false, node_quarantined: false, write_scope_conflict: false, context_missing: false,
};

type Edit = (data: any) => void;
function reasons(edit: Edit, admission?: string) {
  const data = sample();
  edit(data);
  return resumeReasons(data, admission);
}

it("разрешающий набор: ни одна из 19 причин", () => {
  expect(parseResume(sample(), task, NOW)).toEqual(sample());
  expect(resumeReasons(sample(), "admitted")).toEqual(NONE);
});

describe("причины из исходных данных", () => {
  it.each<[string, keyof typeof NONE, Edit]>([
    ["исполнителей нет", "no_executor", (d) => { d.candidates = []; }],
    ["исполнитель занят чужим назначением", "no_executor", (d) => { d.candidates = [{ id: "w", assignment: "as-other" }]; }],
    ["срок связи наступил", "node_unreachable", (d) => { d.node.lastSeen = 89; }],
    ["min выше протокола", "node_incompatible", (d) => { d.node.min = 3; }],
    ["max ниже протокола", "node_incompatible", (d) => { d.node.max = 1; }],
    ["drain запрошен", "node_draining", (d) => { d.node.drain = "requested"; }],
    ["полномочия controller истекли в now", "controller_unavailable", (d) => { d.controller.until = 100; }],
    ["роль не controller", "controller_unavailable", (d) => { d.controller.role = "participant"; }],
    ["модель", "model_unavailable", (d) => { d.required.models = ["m", "m2"]; }],
    ["навык", "skill_missing", (d) => { d.required.skills = ["s", "s2"]; }],
    ["инструмент", "mcp_tool_missing", (d) => { d.required.tools = ["t", "t2"]; }],
    ["механизм", "enforcement_unavailable", (d) => { d.required.mechanisms = ["sandbox", "net"]; }],
    ["конфигурация", "config_violation", (d) => { d.required.config = ["strict", "locked"]; }],
    ["редакция контекста", "context_missing", (d) => { d.available.context = ["doc@2"]; }],
    ["авторизация истекла в now", "auth_expired", (d) => { d.credentials[0].until = 100; }],
    ["истекла вторая авторизация", "auth_expired", (d) => { d.credentials.push({ id: "second", until: 99 }); }],
    ["явный запрет", "policy_denied", (d) => { d.rules[0].effect = "deny"; }],
    ["требуемое действие без разрешения", "policy_denied", (d) => { d.required.actions = ["write", "run"]; }],
    ["расход с резервом выше лимита", "budget_exceeded", (d) => { d.pools[0].spent = 9; }],
    ["превышен второй пул", "budget_exceeded", (d) => { d.pools.push({ id: "p2", limit: 1, spent: 2, reserved: 0, complete: true }); }],
    ["открытый вопрос", "decision_pending", (d) => { d.questions[0].state = "open"; }],
    ["согласование ожидается", "approval_required", (d) => { d.approvals[0].state = "pending"; }],
    ["приёмка запрошена", "acceptance_pending", (d) => { d.acceptance[0].state = "requested"; }],
    ["та же область записи", "write_scope_conflict", (d) => { d.occupied[0].path = "src/lib"; }],
    ["занят вложенный путь", "write_scope_conflict", (d) => { d.occupied[0].path = "src/lib/a.ts"; }],
    ["занят объемлющий путь", "write_scope_conflict", (d) => { d.occupied[0].path = "src"; }],
    ["пересекается вторая область", "write_scope_conflict", (d) => { d.occupied.push({ owner: "z", path: "src" }); }],
  ])("%s → только %s", (_name, reason, edit) => {
    expect(reasons(edit)).toEqual({ ...NONE, [reason]: true });
  });

  it("отказ в согласовании → только policy_denied", () => {
    expect(reasons((d) => { d.approvals[0].state = "denied"; })).toEqual({ ...NONE, policy_denied: true });
  });

  it.each<[string, Edit]>([
    ["свободный исполнитель", (d) => { d.candidates = [{ id: "w", assignment: null }]; }],
    ["занятый и свободный", (d) => { d.candidates = [{ id: "a", assignment: "as-other" }, { id: "b", assignment: null }]; }],
    ["срок связи ещё не наступил", (d) => { d.node.lastSeen = 90; }],
    ["нет назначенного узла", (d) => { d.node = null; }],
    ["протокол на обеих границах", (d) => { d.node.min = 2; d.node.max = 2; }],
    ["лишние возможности", (d) => { d.available.models = ["m", "extra"]; }],
    ["соседний путь с общим началом", (d) => { d.occupied[0].path = "src/library"; }],
    ["своя область", (d) => { d.occupied[0] = { owner: "x", path: "src/lib" }; }],
    ["вопрос снят", (d) => { d.questions[0].state = "superseded"; }],
    ["вопрос истёк", (d) => { d.questions[0].state = "expired"; }],
    ["приёмка отклонена", (d) => { d.acceptance[0].state = "rejected"; }],
  ])("%s — причин нет", (_name, edit) => {
    expect(reasons(edit)).toEqual(NONE);
  });

  it.each([["quarantined", "node_quarantined"], ["draining", "node_draining"], ["pending", "no_executor"], ["revoked", "no_executor"]])("admission %s → %s", (admission, reason) => {
    expect(reasons(() => undefined, admission)).toEqual({ ...NONE, [reason]: true });
  });
});

describe("форма и противоречия → снимок отклонён", () => {
  const parse = (edit: Edit) => {
    const data = sample();
    edit(data);
    return parseResume(data, task, NOW);
  };

  it.each(["", "/src", "src/", "src//lib", "./src", "src/../etc", "src\\lib", " src"])("путь %j", (path) => {
    expect(parse((d) => { d.writes = [path]; })).toBeUndefined();
    expect(parse((d) => { d.occupied[0].path = path; })).toBeUndefined();
  });

  it.each<[string, Edit]>([
    ["пустой идентификатор", (d) => { d.candidates[0].id = ""; }],
    ["идентификатор с пробелом", (d) => { d.available.models = ["m "]; }],
    ["повтор в наборе", (d) => { d.required.models = ["m", "m"]; }],
    ["дробное время", (d) => { d.credentials[0].until = 101.5; }],
    ["отрицательный расход", (d) => { d.pools[0].spent = -1; }],
    ["нулевой срок связи", (d) => { d.node.ttl = 0; }],
    ["min выше max", (d) => { d.node.min = 5; }],
    ["связь из будущего", (d) => { d.node.lastSeen = 101; }],
    ["два пула с одним id", (d) => { d.pools.push({ ...d.pools[0] }); }],
    ["два исполнителя с одним id", (d) => { d.candidates.push({ ...d.candidates[0] }); }],
    ["две авторизации с одним id", (d) => { d.credentials.push({ ...d.credentials[0] }); }],
    ["два вопроса с одним id", (d) => { d.questions.push({ ...d.questions[0] }); }],
    ["два согласования одного действия", (d) => { d.approvals.push({ ...d.approvals[0] }); }],
    ["два правила одного действия", (d) => { d.rules.push({ action: "write", effect: "deny" }); }],
    ["два запроса приёмки", (d) => { d.acceptance.push({ ...d.acceptance[0] }); }],
    ["согласование требуется без действия", (d) => { d.required.actions = []; d.rules = []; }],
    ["согласование требуется, записи нет", (d) => { d.approvals = []; }],
    ["согласование не требуемого действия", (d) => { d.required.approvals = []; }],
    ["согласование чужой задачи", (d) => { d.approvals[0].task = "y"; }],
    ["вопрос не блокирует задачу", (d) => { d.questions[0].blocks = ["y"]; }],
    ["приёмка чужой задачи", (d) => { d.acceptance[0].task = "y"; }],
    ["приёмка другой редакции", (d) => { d.acceptance[0].rev = 1; }],
    ["правило не требуемого действия", (d) => { d.rules.push({ action: "run", effect: "allow" }); }],
    ["требуемой авторизации нет", (d) => { d.required.auth = ["provider", "second"]; }],
    ["лишняя авторизация", (d) => { d.required.auth = []; }],
    ["неполный пул", (d) => { d.pools[0].complete = false; }],
    ["лишнее поле элемента", (d) => { d.pools[0].note = 1; }],
    ["поле через getter", (d) => { Object.defineProperty(d, "writes", { enumerable: true, get: () => [] }); }],
    ["скрытое поле", (d) => { Object.defineProperty(d, "writes", { enumerable: false, value: [] }); }],
    ["символьный ключ", (d) => { d[Symbol("s")] = 1; }],
    ["объект с прототипом", (d) => { d.controller = Object.assign(Object.create({ extra: 1 }), d.controller); }],
    ["разреженный массив", (d) => { d.writes = new Array(1); }],
    ["лишнее свойство массива", (d) => { d.writes.note = 1; }],
  ])("%s", (_name, edit) => {
    expect(parse(edit)).toBeUndefined();
  });

  it.each([undefined, null, "ok", [], { availability: "runnable", block_reason: null }, Promise.resolve(sample())])("вместо набора — %j", (value) => {
    expect(parseResume(value, task, NOW)).toBeUndefined();
  });
});
