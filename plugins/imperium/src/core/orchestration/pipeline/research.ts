// Сценарий исследования определяется решением владельца и ролями, а не ключами стадий.
import { CODE_ROLE, isResearch, OPPONENT_ROLE, SCOUT_ROLE, STAFF_ROLE, type ResearchStep } from "../../domain/pipeline-research.ts";
import { inRun } from "../../ports/stage-brief.ts";
import type { PlanCard, PlanRejection } from "./plan-file.ts";
import type { PipelineDefinition, Stage } from "./types.ts";

export { CODE_ROLE, isResearch, opponentStage, SCOUT_ROLE, STAFF_ROLE, type ResearchStep } from "../../domain/pipeline-research.ts";
export const OFFLINE_RESEARCH = "Работай без сети и веб-поиска.";

export const RESEARCH_REPORTS = [
  { role: "imperium-product", key: "product", title: "Ценность и сценарии", file: "product.md" },
  { role: CODE_ROLE, key: "code", title: "Поиск в своих проектах", file: "local.md" },
  { role: "imperium-tech", key: "tech", title: "Ограничения и стоимость", file: "tech.md" },
  { role: SCOUT_ROLE, key: "web", title: "Внешний поиск", file: "web.md" },
] as const;

export const researchSurvey = (version: Pick<PipelineDefinition, "stages">, stage: Stage | undefined): boolean =>
  isResearch(version) && stage?.kind === "agent" && stage.waitOwner && stage.roles[0]?.role === STAFF_ROLE;

const agentRole = (stage: Stage | undefined): string | undefined => stage?.kind === "agent" ? stage.roles[0]?.role : undefined;

/** После плана роли и соседство стадий определяют работу, в том числе в копии с другими ключами. */
export function researchStep(version: Pick<PipelineDefinition, "stages">, stage: Stage): ResearchStep | undefined {
  if (!isResearch(version)) return undefined;
  const role = agentRole(stage);
  if (role === OPPONENT_ROLE) return "opinion";
  if (role === SCOUT_ROLE) return "trial";
  if (role !== STAFF_ROLE) return undefined;
  const at = version.stages.indexOf(stage);
  if (agentRole(version.stages[at + 1]) === OPPONENT_ROLE) return "proposal";
  if (version.stages[at - 1]?.kind === "fanout") return "compare";
  return undefined;
}

export const DISPUTE_ROUNDS = 2;

export const closedOpinion = ({ phase }: { readonly phase: string }): boolean =>
  phase === "accepted" || phase === "cancelled" || phase === "archived";

export function reportOutput(role: string): string | undefined {
  const report = RESEARCH_REPORTS.find((one) => one.role === role);
  return report === undefined ? undefined : `docs/imperium/{run}/${report.file}`;
}

function quotedPath(path: string): string {
  return /^[\w./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
}

export function reportCommand(runId: string, role: string): string {
  const path = quotedPath(inRun(reportOutput(role)!, runId));
  return `grep -Eq '^Охват:[[:blank:]]+[^[:space:]]' ${path} && grep -Eq '^Вывод:[[:blank:]]+[^[:space:]]' ${path}`;
}

/** Проверка строк, которые читает передача в разработку. */
export function proposalCommand(file: string): string {
  const path = quotedPath(file);
  const program = [
    "{ sub(/\\r$/, \"\") }",
    "/^Кандидат:/ { candidates++; candidate = /^Кандидат:[[:blank:]]*[^[:space:]]/ }",
    "/^Источник:[[:blank:]]*[^[:space:]]/ { source = 1 }",
    "/^Отклонено:/ {",
    "  rejected++;",
    "  if (/^Отклонено:[[:blank:]]+нет[[:blank:]]*$/) none++;",
    "  else if (!/^Отклонено:[[:blank:]]+[^[:space:]].*[[:blank:]]+—[[:blank:]]+[^[:space:]]/) malformed++;",
    "}",
    "END { exit !(candidates == 1 && candidate && source && rejected && !malformed && (!none || rejected == 1)) }",
  ].join(" ");
  return `awk '${program}' < ${path}`;
}

const shape = (field: string, key?: string): PlanRejection => ({ ok: false, code: "shape", field, ...(key === undefined ? {} : { key }) });

function reportFault(card: PlanCard, runId: string, localKey: string): PlanRejection | undefined {
  const expected = card.role === SCOUT_ROLE ? [localKey] : [];
  if (card.after.length !== expected.length || card.after[0] !== expected[0]) return shape("after", card.key);
  if (card.commands.length !== 1 || card.commands[0] !== reportCommand(runId, card.role!)) return shape("commands", card.key);
  return undefined;
}

/** После обычного разбора проверяем комплект отчётов и закрепляем порядок выдачи. */
export function researchPlan(cards: readonly PlanCard[], runId: string): PlanRejection | { ok: true; cards: readonly PlanCard[] } {
  const byRole = new Map(cards.map((card) => [card.role, card]));
  const ordered = RESEARCH_REPORTS.map(({ role }) => byRole.get(role));
  if (cards.length !== RESEARCH_REPORTS.length || ordered.some((card) => card === undefined)) return shape("roles");
  const localKey = byRole.get(CODE_ROLE)!.key;
  for (const card of ordered) {
    const fault = reportFault(card!, runId, localKey);
    if (fault !== undefined) return fault;
  }
  return { ok: true, cards: ordered.map((card) => card!) };
}
