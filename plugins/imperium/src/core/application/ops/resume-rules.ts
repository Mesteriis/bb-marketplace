import type { RawResume } from "./resume-source.ts";

const missing = (required: string[], available: string[]) => required.some(id => !available.includes(id));

function capabilities({ required, available, credentials, at, rules, approvals }: RawResume) {
  const allowed = (action: string) => rules.some(r => r.action === action && r.effect === "allow");
  return {
    model_unavailable: missing(required.models, available.models),
    skill_missing: missing(required.skills, available.skills),
    mcp_tool_missing: missing(required.tools, available.tools),
    enforcement_unavailable: missing(required.mechanisms, available.mechanisms),
    config_violation: missing(required.config, available.config),
    context_missing: missing(required.context, available.context),
    auth_expired: credentials.some(c => c.until <= at),
    policy_denied: rules.some(r => r.effect === "deny") || required.actions.some(a => !allowed(a))
      || approvals.some(a => a.state === "denied"),
  };
}

function topology({ controller, node, at, required }: RawResume, admission?: string) {
  return {
    node_unreachable: node !== null && at - node.lastSeen >= node.ttl,
    node_incompatible: node !== null && (node.min > required.protocol || node.max < required.protocol),
    node_draining: admission === "draining" || node?.drain === "requested",
    controller_unavailable: controller.role !== "controller" || controller.until <= at,
    node_quarantined: admission === "quarantined",
  };
}

// T1176 В2: на недопущенном или отозванном узле исполнителя нет. Пауза снимается, задача ждёт ручного назначения.
const UNASSIGNABLE = ["pending", "revoked"];

// Пути относительно корня проекта, владелец — задача. Сравнение по границе сегмента.
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

export function resumeReasons(data: RawResume, admission?: string) {
  return {
    ...capabilities(data),
    ...topology(data, admission),
    no_executor: UNASSIGNABLE.includes(admission ?? "")
      || !data.candidates.some(c => c.assignment === null || c.assignment === data.assignment),
    write_scope_conflict: data.occupied.some(o => o.owner !== data.task && data.writes.some(w => overlaps(o.path, w))),
    budget_exceeded: data.pools.some(p => p.spent > p.limit - p.reserved),
    decision_pending: data.questions.some(q => q.state === "open"),
    approval_required: data.approvals.some(a => a.state === "pending"),
    acceptance_pending: data.acceptance.some(a => a.state === "requested"),
  };
}
