import { reviewAlternatives } from "./pipeline-change-alternatives.ts";
import { REQUIREMENT_ID } from "../../core/domain/pipeline-requirements.ts";
import { appliedChanges } from "../../core/storage/applied-pipeline-change.ts";
import { compareChangeForecast } from "../../core/application/forecast/change-forecast.ts";
import { readPipelineForecastFacts } from "../../core/application/forecast/pipeline-facts.ts";
import { readForecastRouting } from "../../core/application/forecast/pipeline-route-read.ts";
import { ChangeAlternativesDraft, SingleChangeSubmission, type ImpactWork } from "../../core/domain/pipeline-change-proposal.ts";
import { isChangeWork } from "../../core/domain/pipeline-change.ts";
import { analyzeImpact, analyzeRequirementsChange } from "../../core/planning/impact.ts";
import type { DriverPorts, Machine } from "../../core/orchestration/pipeline/driver.ts";
import { planContext } from "../../core/orchestration/pipeline/plans.ts";
import { readCardFacts } from "../../core/orchestration/pipeline/facts.ts";
import { readCard, readCards } from "../../core/orchestration/pipeline/store.ts";
import { readAcceptedRequirements } from "../../core/orchestration/pipeline/requirements-flow.ts";
import type { PlanParse } from "../../core/domain/pipeline-plan.ts";
import type { SchedulePipeline } from "../../core/ports/pipeline-forecast.ts";
import { canonicalJson, sha256Hex } from "../../core/storage/hash-chain.ts";
import { acceptanceGroup, readRequirementData, reviewsOf, type RequirementData } from "../../core/storage/pipeline-requirement-facts.ts";
import { readJson } from "../../core/storage/pipeline-requirement-plan.ts";
import { requirementsVersion } from "../../core/storage/pipeline-requirements.ts";
import { proposalDiff } from "../../core/storage/project-scheme.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";

function idsOf(reader: SqlReader, table: "context_bundle" | "evidence", ids: string) {
  return reader.all<{ id: string; task_id: string }>(`SELECT id, task_id FROM ${table} WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY id`, [ids]);
}

function workFacts(reader: SqlReader, data: RequirementData): ImpactWork[] {
  const keys = JSON.stringify(data.cards.map(card => card.taskId));
  const evidence = idsOf(reader, "evidence", keys);
  const bundles = idsOf(reader, "context_bundle", keys);
  return [...data.works].flatMap(([key, card]) => {
    if (!card) return [];
    const authors = acceptanceGroup(data, card);
    const reviews = authors.flatMap(author => reviewsOf(data, author));
    const affected = new Set([...authors, ...reviews].map(work => work.taskId));
    const merged = authors.some(work => work.phase === "accepted" || (readJson(work.merge) as { outcome?: string } | undefined)?.outcome === "merged");
    return [{ key, taskId: card.taskId, round: card.round, attemptId: card.attempt,
      merged: merged ? "included" : authors.some(work => work.head !== null) ? "unknown" : "absent",
      checks: [...reviews.map(work => work.taskId), ...data.checks.flatMap(check => affected.has(check.taskId) ? check.checkRunId ?? [] : [])],
      conflicts: authors.filter(work => work.kind === "conflict").map(work => work.taskId),
      bundles: bundles.filter(bundle => affected.has(bundle.task_id)).map(bundle => bundle.id),
      evidence: evidence.filter(item => affected.has(item.task_id)).map(item => item.id) }];
  });
}

function workBlocks(reader: SqlReader, runId: string, facts: readonly ImpactWork[]) {
  const keys = new Map(facts.map(({ key, taskId }) => [taskId, key]));
  return reader.all<{ after: string; task: string }>(`SELECT d.depends_on_task_id AS after,d.task_id AS task FROM task_dependency d
    JOIN pipeline_card c ON c.task_id = d.task_id
    JOIN task s ON s.id = d.depends_on_task_id JOIN task t ON t.id = d.task_id
    WHERE c.campaign_id = ? AND d.kind = 'blocks' AND s.phase NOT IN ('cancelled','archived') AND t.phase NOT IN ('cancelled','archived') ORDER BY d.task_id, d.depends_on_task_id`, [runId])
    .flatMap(row => {
      const from = keys.get(row.after);
      const to = keys.get(row.task);
      return from === undefined && to === undefined ? [] : [{ from: from ?? row.after, to: to ?? row.task }];
    });
}

function historicRequirement(reader: SqlReader, runId: string, ids: Iterable<string>): number {
  const row = reader.get<{ high: number }>(`SELECT COALESCE(MAX(CAST(substr(json_extract(item.value,'$.id'),2) AS INTEGER)),0) AS high
    FROM meta m JOIN json_each(CASE WHEN json_valid(m.value) THEN m.value END,'$.result.items') item
    WHERE CASE WHEN substr(m.key,1,22) = 'pipeline:requirements:' AND json_valid(substr(m.key,23))
      THEN json_extract(substr(m.key,23),'$[0]') END = ?`, [runId]);
  return [...ids].reduce((max, id) => {
    const number = Number(id.slice(1));
    return REQUIREMENT_ID.test(id) && Number.isSafeInteger(number) ? Math.max(max, number) : max;
  }, row?.high ?? 0);
}

type ReviewPorts = Pick<DriverPorts, "uow" | "core" | "machine" | "readBlob"> & {
  readonly branch: Pick<DriverPorts["branch"], "ahead">;
};

async function reachability(ports: ReviewPorts, machine: Machine, runId: string, branch: string, data: RequirementData,
  facts: readonly ImpactWork[], changed: ReadonlySet<string>): Promise<ImpactWork[]> {
  const result: ImpactWork[] = [];
  for (const fact of facts) {
    if (fact.merged !== "unknown" || !changed.has(fact.key)) { result.push(fact); continue; }
    const card = data.works.get(fact.key);
    const head = card?.head;
    if (!head) { result.push(fact); continue; }
    const ahead = await ports.branch.ahead({ hostId: machine.hostId, repository: machine.repository, request: runId }, head, branch);
    result.push(ahead.ok ? { ...fact, merged: ahead.value ? "absent" : "included" } : fact);
  }
  return result;
}

export function changeReviewer(ports: ReviewPorts, schedule: SchedulePipeline): NonNullable<DriverPorts["reviewChange"]> {
  const review: NonNullable<DriverPorts["reviewChange"]> = async (source, raw, run, version, now) => {
    const draft = SingleChangeSubmission.safeParse(raw).data;
    if (!draft) return { ok: false, code: "invalid_proposal" };
    if ("disposition" in draft) return source.classification === "pending"
      ? { ok: true, proposal: { v: 1, disposition: "discussion", reason: draft.reason }, discussion: true }
      : { ok: false, code: "invalid_proposal" };
    const runId = run.campaign_id;
    const snapshot = ports.uow.read(reader => {
      if (requirementsVersion(reader, runId) !== 1) return undefined;
      const history = appliedChanges(reader, runId);
      if (history.damaged) return undefined;
      const data = readRequirementData(reader, runId);
      const requirements = data?.plan.items ?? readAcceptedRequirements(reader, runId)?.items ?? [];
      const cards = readCards(reader, runId);
      const work = readCardFacts(reader, runId, new Set());
      const facts = data ? workFacts(reader, data) : [];
      const historian = historicRequirement(reader, runId, [...history.requirementIds, ...requirements.map(item => item.id)]);
      const projectId = reader.get<{ id: string }>("SELECT project_id AS id FROM campaign WHERE id = ?", [runId])?.id;
      const { runs: [forecast], peers } = readPipelineForecastFacts(reader, { runIds: [runId], asOfMs: now,
        allowed: project => project === projectId, ignoreOwnAnalysis: true, includePeers: true });
      const routing = readForecastRouting(reader, [...(forecast ? [forecast] : []), ...peers]);
      const origin = data?.plan.origin;
      const effective = origin && history.planFor({ taskId: origin.planTaskId, round: origin.planRound, head: origin.planHead });
      const plan: PlanParse | undefined = effective ? { ok: true, cards: effective.plan }
        : origin && readCard(reader, origin.planTaskId)?.plan as PlanParse | undefined;
      return { data, requirements, cards, work, facts, historian, forecast, routing, peers, plan, historicalKeys: history.planKeys,
        blocks: workBlocks(reader, runId, facts), schemeChanges: proposalDiff(reader, runId)?.ids };
    });
    if (!snapshot) return { ok: false, code: "requirements_unavailable" };
    const { data, requirements, cards, plan, historian, forecast, routing, blocks, historicalKeys } = snapshot;
    if (!data || !plan?.ok) {
      if (source.basis.plan !== null) return { ok: false, code: "analysis_incomplete" };
      const summary = analyzeRequirementsChange({ text: source.text, requirements, highestRequirement: historian }, draft);
      const preparations = snapshot.work.filter(card => !isChangeWork(card) && card.kind === "work" && card.plan_key === null)
        .map(card => ({ taskId: card.task_id, stageKey: card.stage_key, no: card.no, phase: card.phase }));
      return summary ? { ok: true, proposal: { v: 1, kind: "requirements", ...summary, forecast: { status: "unknown", reason: "no_plan", asOf: now },
        preparations, previewHash: sha256Hex(canonicalJson([source.text, source.basis, summary])) } } : { ok: false, code: "invalid_proposal" };
    }
    const planCard = cards.find(card => card.task_id === data.plan.origin.planTaskId);
    const stage = version.stages.find(stage => stage.key === planCard?.stage_key);
    if (!stage || stage.kind !== "plan") return { ok: false, code: "change_stale" };
    const machine = forecast && await ports.machine(forecast.projectId, runId);
    const address = machine && "repository" in machine ? machine : undefined;
    const architect = version.stages.find(stage => stage.kind === "agent" && stage.roles[0]?.role === "imperium-architect");
    const architecture = architect && snapshot.work.filter(card => card.stage_key === architect.key && card.phase === "accepted"
      && card.head_commit !== null && card.plan_key === null).sort((a, b) => b.round - a.round)[0];
    const design = architect?.produces && architecture?.head_commit && address
      ? await ports.readBlob?.(address, architecture.head_commit, architect.produces.replaceAll("{run}", runId)) : undefined;
    const changed = new Set(draft.positions.flatMap(item => item.kind === "replace" || item.kind === "remove" ? [item.key] : []));
    const facts = address ? await reachability(ports, address, runId, run.branch, data, snapshot.facts, changed) : snapshot.facts;
    const result = analyzeImpact({ text: source.text, requirements, highestRequirement: historian, plan: plan.cards,
      context: { ...planContext(run, version, stage, snapshot.work), core: ports.core, schemeChanges: snapshot.schemeChanges,
        requirements: { revision: data.plan.revision, ids: requirements.map(item => item.id) } },
      blocks, facts, interfaces: [], historicalKeys: [...historicalKeys, ...cards.flatMap(card => card.plan_key ?? [])],
      ...(design?.kind === "text" ? { design: design.text } : {}),
    }, draft);
    if (!result.ok) return { ok: false, code: [result.code, ...(result.ids ?? [])].join(" ") };
    const impact = result.value;
    const peers = snapshot.peers.map(peer => ({ ...peer, routing: routing.get(peer.runId) }));
    const times = await compareChangeForecast(forecast && { ...forecast, routing: routing.get(runId) }, impact, now, schedule, peers);
    const affected = impact.positions.map(row => row.effect === "keep" ? { ...row, fact: undefined } : row);
    const previewHash = sha256Hex(canonicalJson([source.text, source.basis, architecture?.head_commit ?? null, { ...impact, positions: affected }]));
    return { ok: true, proposal: { v: 1, kind: "plan", ...impact, forecast: times, previewHash } };
  };
  return (source, raw, run, version, now) => {
    const choice = ChangeAlternativesDraft.safeParse(raw).data;
    const one = (body: unknown) => review(source, body, run, version, now);
    return choice ? reviewAlternatives(choice, one) : one(raw);
  };
}
