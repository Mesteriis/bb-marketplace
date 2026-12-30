import { performancePlanKey, readPerformancePlan } from "../../storage/pipeline-performance-plan.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { IMPERIUM_QUALITY_PATH } from "../../domain/card-scope.ts";
import type { QualityStep } from "../../domain/pipeline-checks.ts";
import type { RequestBranchTarget } from "../../ports/request-branch.ts";
import { withAdvisoryWholeQuality, type WholeCheckReport } from "../../storage/pipeline-whole-check.ts";
import type { PerformanceControl } from "./performance-control.ts";
import type { DriverPorts } from "./driver.ts";
import { isResearch } from "./research.ts";
import { readRun } from "./store.ts";
import type { PipelineRun, PipelineVersion } from "./types.ts";

function qualityStep(version: PipelineVersion): QualityStep | undefined {
  return version.stages.flatMap(stage => stage.kind === "owner" ? [] : stage.verify)
    .filter((step): step is QualityStep => step.kind === "quality").at(-1);
}

function finalStep(version: PipelineVersion): QualityStep {
  return { kind: "quality", mode: qualityStep(version)?.mode ?? "no-regression",
    limits: { complexity: null, fileLines: null, functionLines: null }, byLanguage: {} };
}

export function needsWholeQuality(ports: DriverPorts, run: PipelineRun, version: PipelineVersion): boolean {
  if (!ports.quality || isResearch(version)) return false;
  return ports.uow.read(reader => {
    const saved = metaGet(reader, performancePlanKey(run.campaign_id));
    if (saved === "null") return false;
    if (saved === '"invalid"') return true;
    const planned = readPerformancePlan(reader, run.campaign_id, ports.now());
    return planned ? !planned.onEachCard : qualityStep(version) !== undefined;
  });
}

export async function discoverWholeQuality(ports: DriverPorts, run: PipelineRun, version: PipelineVersion, project: string,
  task: string | null, where: RequestBranchTarget): Promise<boolean> {
  const quality = ports.quality;
  if (!quality?.discover || task === null || isResearch(version) || qualityStep(version)) return true;
  const campaign = run.campaign_id;
  const key = performancePlanKey(campaign);
  if (!ports.uow.read(reader => metaGet(reader, key) === undefined && quality.allowed(reader, { project, campaign, task }))) return true;
  const found = await quality.discover(project, { hostId: where.hostId, repository: where.repository, branch: run.branch }, campaign);
  if (found === undefined || ports.stopped()) return false;
  ports.uow.run(tx => {
    if (readRun(tx, campaign)?.rev === run.rev && metaGet(tx, key) === undefined) {
      metaSet(tx, key, JSON.stringify(found), ports.now(), "pipeline");
    }
  });
  return true;
}

export function unavailableWholeQuality(version: PipelineVersion, head: string, at: number): WholeCheckReport["quality"] {
  return { startedAt: at, endedAt: at, outcome: "unmeasured", report: {
    base: null, head, mode: finalStep(version).mode, policy: "repository", measured: [], findings: [],
    status: "unmeasured", unmeasured: [{ language: "other", metric: "performance", files: 1,
      reason: "policy_unavailable", location: IMPERIUM_QUALITY_PATH }],
  } };
}

export async function collectWholeQuality(
  ports: DriverPorts, run: PipelineRun, version: PipelineVersion, scope: { project: string; task: string | null },
  where: RequestBranchTarget, head: string, control: PerformanceControl,
): Promise<WholeCheckReport["quality"]> {
  const { quality } = ports;
  const { project, task } = scope;
  if (quality === undefined || task === null || !ports.uow.read(reader => quality.allowed(reader, { project, task, campaign: run.campaign_id }))) return undefined;
  const startedAt = ports.now();
  const step = finalStep(version);
  const measured = await quality.measure(project, {
    hostId: where.hostId, repository: where.repository, branch: run.branch, head, copy: null,
    today: new Date(startedAt).toISOString().slice(0, 10), performanceScope: "final",
  }, control, run.campaign_id);
  if (control.stopped()) return undefined;
  if (!measured.ok || measured.value.head !== head) {
    const configured = ports.uow.read(reader => readPerformancePlan(reader, run.campaign_id, ports.now()));
    if (!configured || configured.onEachCard) return undefined;
    return { startedAt, endedAt: ports.now(), outcome: "unmeasured", report: {
      base: null, head, mode: step.mode, policy: "repository", measured: [], findings: [],
      status: "unmeasured", unmeasured: [{ language: "other", metric: "performance", files: 1, reason: "tool_error" }],
    } };
  }
  if (measured.value.performance === undefined) return undefined;
  const { outcome, report } = quality.decide(step, measured.value, []);
  return { startedAt, endedAt: ports.now(), outcome, report };
}

export function includeQuality(report: WholeCheckReport, quality: WholeCheckReport["quality"]): WholeCheckReport {
  return withAdvisoryWholeQuality(report, quality);
}
