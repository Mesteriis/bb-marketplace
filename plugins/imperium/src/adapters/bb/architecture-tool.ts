import { z } from "zod";
import type { PluginAgentConfigurationContext, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { schemeFindings } from "../../core/domain/scheme-findings.ts";
import { schemeDiff, type Scheme } from "../../core/domain/project-scheme.ts";
import { SchemeChanges, changeKeys, changesOf } from "../../core/domain/scheme-proposal.ts";
import { ARCHITECT_ROLE, SCHEME_ADVICE_STEP, schemeAuthor } from "../../core/orchestration/pipeline/scheme-design.ts";
import { readRun, readVersion, touchRun } from "../../core/orchestration/pipeline/store.ts";
import type { ThreadsPort } from "../../core/ports/threads.ts";
import { beginSchemeProposal, proposeScheme, readLinksForScheme, readScheme, readSchemeProposal } from "../../core/storage/project-scheme.ts";
import { readAttemptRoleVersion } from "../../core/storage/role-versions.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { checkArchitecture } from "./architecture-check.ts";
import { limited } from "./code-graph-tool-query.ts";
import { graphAccessIn, graphCardIn, graphProjectBinding, graphThreadAccess, graphToolPorts,
  sameGraphAccess, type CodeGraphToolSource } from "./code-graph-tool.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { registerImperiumTool } from "./tools.ts";

export const ARCHITECTURE_TOOL = "imperium_architecture";
const params = z.strictObject({ action: z.enum(["show", "inspect", "check", "propose"]), changes: SchemeChanges.optional() });
type Input = z.output<typeof params>;
type Access = NonNullable<Awaited<ReturnType<typeof graphThreadAccess>>>;
type Card = NonNullable<Access["card"]>;
const read = createHostReader({ defaultTimeoutMs: 44_000 });

const text = (value: string, isError = false): PluginAgentToolResult => ({ content: [{ type: "text", text: value }], isError });
const denied = () => text("Архитектурная схема недоступна для этого действия.", true);
const answer = (value: { results: readonly unknown[]; status?: string; reason?: string }, error = false) =>
  text(limited({ ...value, hidden: 0 }), error);

/** Работающей попытку делает первый отчёт, а предложение по поручению вносят до него. */
const PROPOSING: ReadonlySet<string> = new Set(["dispatching", "running", "awaiting_input"]);

function canPropose(reader: SqlReader, card: Card): boolean {
  const run = readRun(reader, card.campaign);
  if (run?.state !== "running" || card.stage !== run.stage_key || run.version === null) return false;
  if (!PROPOSING.has(card.state)) return false;
  if (assignmentRole(reader, card.attemptId) !== ARCHITECT_ROLE) return false;
  if (card.step === SCHEME_ADVICE_STEP) return currentAdvice(reader, card);
  const stage = readVersion(reader, run.pipeline_id, run.version)?.stages.find(item => item.key === run.stage_key);
  return schemeAuthor(stage, card.kind, card.role);
}

function currentAdvice(reader: SqlReader, card: Card): boolean {
  return card.kind === "verify" && card.role === ARCHITECT_ROLE && reader.get(`SELECT 1 FROM execution_attempt a
    JOIN pipeline_card c ON c.task_id=a.task_id JOIN pipeline_card s ON s.task_id=c.subject_task_id
    JOIN task t ON t.id=s.task_id WHERE a.id=? AND c.campaign_id=s.campaign_id AND c.round=s.round AND t.phase='review'`, [card.attemptId]) !== undefined;
}

function assignmentRole(reader: SqlReader, attemptId: string): string | undefined {
  return readAttemptRoleVersion(reader, attemptId)?.roleId ?? reader.get<{ role_id: string }>(
    `SELECT p.role_id FROM execution_attempt a JOIN assignment s ON s.id=a.assignment_id
     JOIN agent_profile_revision_source p ON p.revision_id=s.profile_revision_id WHERE a.id=?`, [attemptId])?.role_id;
}

export function architectureOffered(context: TransportsContext, seen: PluginAgentConfigurationContext): boolean {
  try {
    return context.storage.uow.read(reader => {
      const binding = graphProjectBinding(reader, context.nodeId, seen.project.id);
      if (!binding) return false;
      const card = graphCardIn(context, reader, seen, binding);
      return !!card?.kind && readScheme(reader, binding.projectId) !== undefined;
    });
  } catch { return false; }
}

function schemeRows(section: string, scheme: Scheme | undefined) {
  return scheme ? [...scheme.blocks.map(block => ({ section, block })), ...scheme.rules.map(rule => ({ section, rule }))] : [];
}

function show(accepted: Scheme | undefined, row: ReturnType<typeof readSchemeProposal>) {
  const diff = row && schemeDiff(row.base, row.scheme);
  const ids = diff ? changeKeys(diff) : [];
  const changes = diff ? changesOf(diff, row?.reasons).map((change, i) => ({ section: "difference", id: ids[i], change })) : [];
  return answer({ status: accepted ? "available" : "not_available", results: [
    ...changes, ...schemeRows("accepted", accepted), ...schemeRows("proposed", row?.scheme),
  ] });
}

function inspect(reader: SqlReader, projectId: string, scheme: Scheme | undefined) {
  const links = scheme && readLinksForScheme(reader, projectId, scheme);
  return !scheme || !links ? answer({ status: "not_checked", reason: "Нет схемы, карты или графа файлов.", results: [] })
    : answer({ status: "checked", results: schemeFindings(scheme, links) });
}

function ownCard(context: TransportsContext, reader: SqlReader, caller: PluginAgentToolContext, initial: Access) {
  const live = graphAccessIn(context, reader, caller.threadId, caller.projectId);
  return sameGraphAccess(initial, live) && live?.card?.kind ? live.card : undefined;
}

function propose(context: TransportsContext, caller: PluginAgentToolContext, access: Access, changes: readonly z.output<typeof SchemeChanges>[number][]) {
  const saved = context.storage.uow.run(tx => {
    const card = ownCard(context, tx, caller, access);
    if (!card || !canPropose(tx, card)) return undefined;
    const extend = card.step === SCHEME_ADVICE_STEP;
    const now = context.clock.now();
    if (extend) beginSchemeProposal(tx, card.campaign, card.projectId, now);
    const result = proposeScheme(tx, card.campaign, changes, now, extend);
    if (result.ok) touchRun(tx, card.campaign);
    return result;
  }, { immediate: true });
  if (!saved.ok || !saved.value) return denied();
  return saved.value.ok ? answer({ status: "proposed", results: [] }) : answer({ status: "invalid", results: saved.value.problems }, true);
}

function observe(context: TransportsContext, caller: PluginAgentToolContext, access: Access, input: Input) {
  return context.storage.uow.read(reader => {
    const card = ownCard(context, reader, caller, access);
    if (!card) return undefined;
    const accepted = readScheme(reader, access.scope.projectId);
    const row = readSchemeProposal(reader, card.campaign);
    if (input.action === "show") return { reply: show(accepted, row) };
    if (input.action === "inspect") return { reply: inspect(reader, access.scope.projectId, row?.scheme ?? accepted) };
    return { scheme: row?.scheme ?? accepted, base: row?.base ?? accepted };
  });
}

export function registerArchitectureTool(context: TransportsContext, threads: ThreadsPort, source?: CodeGraphToolSource): void {
  const ports = source && graphToolPorts(context, source);
  registerImperiumTool(context.bb.agents, { name: ARCHITECTURE_TOOL, parameters: params,
    description: "Архитектурная схема своей заявки: показать, обследовать, сверить копию. Предложение принимает только от архитектора." },
  async (raw, caller) => {
    const input = params.safeParse(raw);
    if (!input.success || !validFields(input.data) || JSON.stringify(raw).length > 64_000) return text("Неверный запрос архитектурной схемы.", true);
    const done = await read({ signal: caller.signal }, signal => useTool(context, threads, ports, input.data, caller, signal));
    return done.ok ? done.value : text("Не удалось прочитать архитектурную схему.", true);
  });
}

const validFields = ({ action, changes }: Input): boolean => (action === "propose") === (changes !== undefined);

async function useTool(context: TransportsContext, threads: ThreadsPort, ports: ReturnType<typeof graphToolPorts> | undefined,
  input: Input, caller: PluginAgentToolContext, signal: AbortSignal) {
  const access = await graphThreadAccess(context, threads, caller, signal);
  if (!access?.card?.kind || signal.aborted || context.stopping()) return denied();
  if (input.action === "propose" && input.changes) return propose(context, caller, access, input.changes);
  const view = observe(context, caller, access, input);
  if (!view) return denied();
  if (view.reply) return view.reply;
  if (!view.scheme || !view.base) return answer({ status: "not_checked", reason: "Нет принятой схемы.", results: [] });
  const checked = await checkArchitecture(context, threads, ports, caller, access, view.base, view.scheme, signal);
  return checked ? answer(checked) : denied();
}
