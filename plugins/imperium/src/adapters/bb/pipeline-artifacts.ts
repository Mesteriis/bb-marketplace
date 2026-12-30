import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
import { damagedChange } from "../../core/storage/applied-pipeline-change.ts";
import { resultPath } from "../../core/orchestration/pipeline/result-file.ts";
import { readRun, readRuns, readVersion, touchRun } from "../../core/orchestration/pipeline/store.ts";
import type { PipelineRun } from "../../core/orchestration/pipeline/types.ts";
import { brokenWholeTail, resetCheckedOffer, wholeCheckOf, wholeOfferState } from "../../core/orchestration/pipeline/whole-check.ts";
import { canonicalJson, sha256Hex } from "../../core/storage/hash-chain.ts";
import { offeredRequirementSnapshot } from "../../core/storage/pipeline-requirement-snapshot.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { projectSource, type ProjectSource } from "./pipeline-files.ts";
import { MAX_RESULT_FILES, qualityHostContract } from "./quality-host.ts";

const TIME_BUDGET = 5_000;
const readHost = createHostReader({ defaultTimeoutMs: TIME_BUDGET });

const offered = (reader: SqlReader) => readRuns(reader, "waiting_owner")
  .filter(run => run.wait_reason === "result_ready" && run.merging_head === null && !damagedChange(reader, run.campaign_id));

export function markResultFiles(uow: UnitOfWork): void {
  const saved = uow.run(tx => {
    for (const run of offered(tx)) {
      if (run.wait_params?.resultVerification === "pending") continue;
      tx.run("UPDATE pipeline_run SET wait_params_json = json_set(wait_params_json,'$.resultVerification','pending') WHERE campaign_id = ?", [run.campaign_id]);
      touchRun(tx, run.campaign_id);
    }
  });
  if (!saved.ok) throw new Error(saved.error.code);
}

function currentBinding(reader: SqlReader, campaign: string, node: string) {
  const project = reader.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [campaign]);
  return project && activeRequestBinding(reader, campaign, project.project_id, node);
}

function offerFiles(reader: SqlReader, run: PipelineRun, node: string) {
  const version = run.version === null ? undefined : readVersion(reader, run.pipeline_id, run.version);
  if (!version) return undefined;
  const expected = run.wait_params?.resultSnapshotHash;
  const snapshot = typeof expected === "string" ? offeredRequirementSnapshot(reader, run.campaign_id, run.result_head) : undefined;
  const broken = wholeOfferState(reader, run) === "stale"
    || brokenWholeTail(reader, wholeCheckOf(reader, run.campaign_id))
    || (typeof expected === "string" && (snapshot === undefined || sha256Hex(canonicalJson(snapshot)) !== expected));
  return { run, broken, path: resultPath(version, run.campaign_id), binding: currentBinding(reader, run.campaign_id, node) };
}

type Offer = NonNullable<ReturnType<typeof offerFiles>>;
type FileOffer = Offer & { run: PipelineRun & { result_head: string } };
type Dependencies = Pick<TransportsContext, "bb" | "clock" | "nodeId" | "storage" | "stopping">;
type Issue = "project_unbound" | "host_unavailable" | "commit_missing";
type Verification = "broken" | "verified" | "pending" | Issue;
type Project = { id: string; source: ProjectSource; offers: FileOffer[] };
type Batch = { size: number; after?: string };
type Progress = Map<string, Batch>;

const active = (deps: Dependencies, signal: AbortSignal) =>
  !signal.aborted && !deps.stopping() && deps.storage.safeMode.current() === null;

function currentOffer(reader: SqlReader, run: PipelineRun) {
  const current = readRun(reader, run.campaign_id);
  if (!damagedChange(reader, run.campaign_id) && current?.rev === run.rev && current.state === "waiting_owner" && current.wait_reason === "result_ready"
    && current.merging_head === null && current.wait_params?.resultVerification === "pending") {
    return { run: current, params: current.wait_params };
  }
}

function boundVerification(reader: SqlReader, node: string, offer: Offer, state: Verification): Verification | undefined {
  const binding = currentBinding(reader, offer.run.campaign_id, node);
  if (binding === undefined) return "project_unbound";
  if (binding.id === offer.binding?.id && binding.rev === offer.binding.rev) return state;
}

function saveVerification(deps: Dependencies, signal: AbortSignal, offer: Offer, state: Verification): void {
  if (!active(deps, signal)) return;
  const id = offer.run.campaign_id;
  const saved = deps.storage.uow.run(tx => {
    const current = currentOffer(tx, offer.run);
    if (!current) return;
    const outcome = boundVerification(tx, deps.nodeId, offer, state);
    if (outcome === undefined) return;
    if (outcome === "broken") {
      resetCheckedOffer(tx, current.run, { actor: "pipeline", now: deps.clock.now() }, true);
      return;
    }
    const { resultVerification, resultVerificationIssue, ...kept } = current.params;
    const issue = outcome === "pending" || outcome === "verified" ? undefined : outcome;
    if (outcome !== "verified" && resultVerificationIssue === issue) return;
    const params = outcome === "verified" ? kept : { ...kept, resultVerification, ...(issue && { resultVerificationIssue: issue }) };
    tx.run("UPDATE pipeline_run SET wait_params_json = ? WHERE campaign_id = ?", [JSON.stringify(params), id]);
    touchRun(tx, id);
  });
  if (!saved.ok) throw new Error(saved.error.code);
}

function nextBatch(offers: readonly FileOffer[], { size, after }: Batch): FileOffer[] {
  const sorted = [...offers].sort((a, b) => a.run.campaign_id.localeCompare(b.run.campaign_id));
  const start = after === undefined ? 0 : sorted.findIndex(offer => offer.run.campaign_id.localeCompare(after) > 0);
  return rotate(sorted, Math.max(0, start)).slice(0, size);
}

function saveBatch(deps: Dependencies, signal: AbortSignal, group: readonly FileOffer[], value: unknown): void {
  const parsed = qualityHostContract.verifyResultFiles.output.safeParse(value);
  const files = parsed.success && parsed.data.ok ? parsed.data.files : [];
  for (const [i, offer] of group.entries()) {
    const file = files.length === group.length ? files[i] : undefined;
    if (file === undefined || "unavailable" in file) {
      saveVerification(deps, signal, offer, "pending");
    } else if ("commitMissing" in file) {
      saveVerification(deps, signal, offer, "commit_missing");
    } else {
      const expected = offer.run.wait_params?.resultFileHash;
      const broken = file.sha256 === null || (typeof expected === "string" && file.sha256 !== expected);
      saveVerification(deps, signal, offer, broken ? "broken" : "verified");
    }
  }
}

async function verifyProject(deps: Dependencies, stopped: AbortSignal, signal: AbortSignal, { id, source, offers }: Project, progress: Progress) {
  const batch = progress.get(id) ?? { size: MAX_RESULT_FILES };
  const group = deps.storage.uow.read(reader => nextBatch(offers, batch).filter(offer => !damagedChange(reader, offer.run.campaign_id)));
  if (group.length === 0) return "done";
  const after = group.at(-1)!.run.campaign_id;
  const files = group.map(offer => ({ commit: offer.run.result_head, path: offer.path }));
  const reply = await readHost({ signal }, inner => {
    const client = deps.bb.hosts.experimental_client({ contract: qualityHostContract });
    return client.call("verifyResultFiles", { repository: source.path, files }, { hostId: source.hostId, signal: inner, timeoutMs: TIME_BUDGET });
  });
  if (reply.ok) {
    saveBatch(deps, signal, group, reply.value);
    progress.set(id, { size: batch.size, after });
    return "done";
  }
  if (!active(deps, stopped)) return "timed_out";
  if (reply.error.code !== "AdapterTimeout" && !signal.aborted) return "offline";
  if (group.length > 1) {
    progress.set(id, { ...batch, size: Math.floor(group.length / 2) });
  } else {
    progress.set(id, { size: 1, after });
    saveVerification(deps, stopped, group[0]!, "host_unavailable");
  }
  return "timed_out";
}

function pendingProjects(deps: Dependencies, signal: AbortSignal): Map<string, FileOffer[]> {
  const { uow } = deps.storage;
  const offers = uow.read(reader => offered(reader).filter(run => run.wait_params?.resultVerification === "pending")
    .flatMap(run => offerFiles(reader, run, deps.nodeId) ?? []));
  const projects = new Map<string, FileOffer[]>();
  for (const offer of offers) {
    if (!offer.binding) {
      saveVerification(deps, signal, offer, "project_unbound");
    } else if (offer.broken || offer.run.result_head === null) {
      saveVerification(deps, signal, offer, "broken");
    } else {
      const { bb_project_id: binding } = offer.binding;
      const queued = projects.get(binding) ?? [];
      queued.push({ ...offer, run: { ...offer.run, result_head: offer.run.result_head } });
      projects.set(binding, queued);
    }
  }
  return projects;
}

async function projectsByHost(deps: Dependencies, signal: AbortSignal, pending: Map<string, FileOffer[]>): Promise<Project[][]> {
  const projects = await Promise.all([...pending].map(async ([binding, offers]) => {
    const found = await readHost({ signal }, inner => projectSource(deps.bb.sdk, binding, inner));
    if (found.ok && found.value) return { id: binding, source: found.value, offers };
    for (const offer of offers) saveVerification(deps, signal, offer, "host_unavailable");
  }));
  const hosts = new Map<string, Project[]>();
  for (const project of projects) {
    if (!project) continue;
    const { hostId } = project.source;
    const group = hosts.get(hostId) ?? [];
    group.push(project);
    hosts.set(hostId, group);
  }
  return [...hosts.values()];
}

function rotate<T>(items: readonly T[], turn: number): T[] {
  if (items.length === 0) return [];
  const start = turn % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

async function verifyMachine(deps: Dependencies, stopped: AbortSignal, projects: readonly Project[], progress: Progress): Promise<void> {
  const deadline = AbortSignal.any([stopped, AbortSignal.timeout(TIME_BUDGET)]);
  for (const [index, project] of projects.entries()) {
    if (!active(deps, deadline)) return;
    const result = await verifyProject(deps, stopped, deadline, project, progress);
    if (result === "done") continue;
    if (result === "timed_out") return;
    for (const remaining of projects.slice(index)) {
      for (const offer of remaining.offers) saveVerification(deps, stopped, offer, "host_unavailable");
    }
    return;
  }
}

/** У каждой машины свой срок. Размер и место чтения пакета сохраняются между проходами. */
export function createResultFileVerifier(deps: Dependencies, stopped: AbortSignal) {
  const progress: Progress = new Map();
  return async (turn: number): Promise<void> => {
    if (!active(deps, stopped)) return;
    const pending = pendingProjects(deps, stopped);
    for (const id of progress.keys()) {
      if (!pending.has(id)) progress.delete(id);
    }
    const hosts = await projectsByHost(deps, stopped, pending);
    const outcomes = await Promise.allSettled(rotate(hosts, turn).map(projects => verifyMachine(deps, stopped, rotate(projects, turn), progress)));
    const failed = outcomes.find(outcome => outcome.status === "rejected");
    if (failed !== undefined) throw failed.reason;
  };
}
