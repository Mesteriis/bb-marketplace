// К-Q3: для измерения фиксируются круг и вершина. Долгое чтение репозитория не держит транзакцию.
import { performanceControl, type PerformanceControl } from "./performance-control.ts";
import { activeCheckStart, cardCheckStarts } from "./check-attempts.ts";
import type { PerformancePlan } from "../../domain/quality-performance.ts";
import { hasRequiredProfileGap } from "../../domain/quality-report.ts";
import type { QualityStep } from "../../domain/pipeline-checks.ts";
import type { AdapterResult } from "../../ports/errors.ts";
import type { DecideQuality, QualityDecision } from "../../ports/pipeline-quality.ts";
import type { QualityMeasure, QualityMeasureRequest } from "../../ports/quality-measure.ts";
import { priorQualityReturns, readQuality, saveQualityResult, type QualityCheckKey } from "../../storage/pipeline-quality.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { DriverPorts, Machine } from "./driver.ts";
import { readCard, readRun, rerunCheck, startCheck, touchCard } from "./store.ts";
import type { PipelineRun } from "./types.ts";

type Scope = { readonly campaign: string; readonly project: string; readonly task: string };
export interface QualityDriverPort {
  allowed(reader: SqlReader, scope: Scope): boolean;
  /** null — сценария нет, undefined — политику прочитать не удалось. */
  discover?(project: string, input: Pick<QualityMeasureRequest, "hostId" | "repository" | "branch">, campaignId?: string): Promise<PerformancePlan | "invalid" | null | undefined>;
  measure(project: string, input: Omit<QualityMeasureRequest, "defaultBranch">, control?: PerformanceControl, campaignId?: string): Promise<AdapterResult<QualityMeasure>>;
  reconcilePerformance?(): Promise<void>;
  decide: DecideQuality;
}

interface Start {
  readonly key: QualityCheckKey;
  readonly scope: Scope;
  readonly head: string;
  readonly headBranch: string | null;
  readonly at: number;
}

const canMeasure = (reader: SqlReader, scope: Scope, quality: QualityDriverPort): boolean =>
  readRun(reader, scope.campaign)?.state === "running" && quality.allowed(reader, scope);

export function startQuality(tx: Tx, scope: Scope, key: QualityCheckKey, at: number, quality: QualityDriverPort): Start | undefined {
  const card = readCard(tx, key.task_id);
  if (!canMeasure(tx, scope, quality) || card?.round !== key.round || card.head_commit === null) return undefined;
  const check = { ...key, run_id: null, commit_sha: card.head_commit };
  const stamp = { actor: "pipeline", now: at };
  if (!startCheck(tx, check, stamp) && !rerunCheck(tx, check, stamp)) return undefined;
  return { key, scope, head: card.head_commit, headBranch: card.head_branch, at };
}

/** Копия нужна только для go vet. Чтение объектов git работает и без неё. */
async function qualityCopy(ports: DriverPorts, started: Start, machine: Machine): Promise<string | null> {
  const threads = ports.uow.read((reader) => reader.all<{ thread: string }>(
    `SELECT a.thread_id AS thread FROM pipeline_card c JOIN task t ON t.id = c.task_id
     JOIN execution_attempt a ON a.id = t.current_attempt_id
     WHERE c.campaign_id = ? AND (c.task_id = ? OR (c.subject_task_id = ? AND c.round = ?))
       AND a.thread_id IS NOT NULL ORDER BY c.kind = 'verify' DESC, c.step DESC`,
    [started.scope.campaign, started.key.task_id, started.key.task_id, started.key.round],
  ));
  for (const { thread } of threads) {
    const copy = await ports.branch.workspaceOf(thread);
    if (copy.ok && copy.value.hostId === machine.hostId && copy.value.branch === started.headBranch) return copy.value.path;
  }
  return null;
}

async function measuredDecision(
  ports: DriverPorts, quality: QualityDriverPort, run: PipelineRun, machine: Machine, started: Start, step: QualityStep, copy: string | null, control: PerformanceControl,
): Promise<QualityDecision | undefined> {
  const result = await quality.measure(started.scope.project, {
    hostId: machine.hostId, repository: machine.repository, branch: run.branch, head: started.head, copy,
    today: new Date(started.at).toISOString().slice(0, 10),
  }, control, started.scope.campaign);
  if (!result.ok || result.value.head !== started.head || ports.stopped()) return undefined;
  const history = ports.uow.read((reader) => priorQualityReturns(reader, started.key));
  return quality.decide(step, result.value, history);
}

function noMeasurement(started: Start, step: QualityStep): QualityDecision {
  return { outcome: "unmeasured", blocked: [], report: {
    base: null, head: started.head, mode: step.mode, policy: "pipeline", status: "unmeasured", measured: [], unmeasured: [], findings: [],
  } };
}

function pendingProfile(ports: DriverPorts, started: Start): boolean {
  const { task_id, round, step } = started.key;
  return ports.uow.read((reader) => {
    const report = readQuality(reader, task_id, round, step);
    return report?.head === started.head && hasRequiredProfileGap(report);
  });
}

export async function collectQuality(
  ports: DriverPorts, quality: QualityDriverPort, run: PipelineRun, machine: Machine, started: Start, step: QualityStep, last: boolean,
): Promise<string | undefined> {
  const copy = await qualityCopy(ports, started, machine);
  if (ports.stopped() || !ports.uow.read((reader) => canMeasure(reader, started.scope, quality))) return undefined;
  const startsKey = cardCheckStarts(started.key.task_id, started.key.round, started.key.step);
  const control = performanceControl(ports, run.campaign_id, reader => {
    const card = readCard(reader, started.key.task_id);
    return activeCheckStart(reader, startsKey) && card?.round === started.key.round && card.head_commit === started.head;
  });
  const decision = await measuredDecision(ports, quality, run, machine, started, step, copy, control).catch((error: unknown) => {
    ports.report(error);
    return undefined;
  });
  if (control.stopped()) return undefined;
  const retry = decision === undefined || (decision.outcome === "unmeasured" && decision.retry === true);
  const profilePending = decision?.outcome === "unmeasured" && hasRequiredProfileGap(decision.report);
  if (retry && !last && !profilePending) return "quality_measure_failed";
  // Сбой повторного чтения не снимает уже записанный обязательный профиль с той же вершины.
  if (decision === undefined && pendingProfile(ports, started)) return "quality_measure_failed";
  const saved = ports.uow.run((tx) => {
    if (!activeCheckStart(tx, startsKey) || !canMeasure(tx, started.scope, quality)) return false;
    const written = saveQualityResult(tx, started.key, started.at, decision ?? noMeasurement(started, step), ports.now());
    if (written) touchCard(tx, started.key.task_id);
    return written;
  });
  if (!saved.ok) return "quality_report_not_saved";
  return profilePending && saved.value ? "quality_measure_failed" : undefined;
}
