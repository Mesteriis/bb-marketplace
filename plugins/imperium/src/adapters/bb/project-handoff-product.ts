import { randomUUID } from "node:crypto";
import { dirname, join, normalize } from "node:path";
import { operationError } from "../../core/application/errors.ts";
import { readRunMeta, recordRunMeta, type Choice, type ChoiceObservation } from "../../core/application/ops/pipeline-choice.ts";
import type { Result } from "../../core/application/result.ts";
import type { RequestBranchTarget } from "../../core/ports/request-branch.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";
import type { StagedRepository } from "./empty-repository.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { refused, unknownOutcome } from "./panel.ts";
import { createProjectsRepoFactsSource } from "./projects-repo-facts.ts";
import { createRequestBranch } from "./request-branch.ts";

type Host = ReturnType<typeof createRequestBranch>;
type Step = "result" | "directory" | "git" | "bb_project" | "binding" | "decision";

export const handoffFailure = (step: Step) => refused(operationError("handoff_failed", { step }, { retryable: true }));

interface Plan {
  readonly fingerprint: string;
  readonly path: string;
  readonly name: string;
  readonly hostId: string;
  readonly staged?: StagedRepository;
  readonly temp?: string;
  readonly publishing?: true;
  readonly registering?: true;
  readonly project?: string;
}

const planKey = (id: string) => `run-handoff:${id}`;
const fingerprint = (payload: Choice) => sha256Hex(JSON.stringify(payload));

const load = (context: TransportsContext, id: string) =>
  context.storage.uow.read((reader) => readRunMeta<Plan>(reader, planKey(id)));

const save = (context: TransportsContext, id: string, plan: Plan) => context.storage.uow.run((tx) =>
  recordRunMeta(tx, planKey(id), plan, context.clock.now(), "project-handoff"),
).ok;

const forget = (context: TransportsContext, id: string) =>
  context.storage.uow.run((tx) => tx.run("DELETE FROM meta WHERE key = ?", [planKey(id)])).ok;

const temporary = (plan: Plan) => plan.temp ?? plan.staged?.temp;

export const productPath = (context: TransportsContext, target: RequestBranchTarget, name: string) =>
  load(context, target.request)?.path ?? join(dirname(target.repository), name);

async function sameProjects(context: TransportsContext, plan: Plan) {
  const projects = await context.bb.sdk.projects.list({ signal: AbortSignal.timeout(10_000) });
  return projects.filter((project) => project.sources.some((source) =>
    source.type === "local_path" && source.hostId === plan.hostId && normalize(source.path) === plan.path));
}

type BbProject = Awaited<ReturnType<TransportsContext["bb"]["sdk"]["projects"]["create"]>>;

function productSource(project: BbProject, plan: Plan): boolean {
  const source = project.sources[0];
  return project.sources.length === 1 && source?.type === "local_path" && source.hostId === plan.hostId && source.path === plan.path;
}

function recoveryId(project: BbProject, plan: Plan): string | Result {
  const expected = plan.project === undefined || project.id === plan.project;
  return plan.registering && expected && productSource(project, plan) && project.name === plan.name
    ? project.id : handoffFailure("bb_project");
}

async function registerProduct({ context, target, interrupted }: Product, plan: Plan): Promise<string | Result> {
  const found = await sameProjects(context, plan);
  if (interrupted()) return unknownOutcome();
  if (found.length > 1) return handoffFailure("bb_project");
  const known = found[0];
  if (known !== undefined) return recoveryId(known, plan);
  if (plan.project !== undefined) return handoffFailure("bb_project");
  if (!save(context, target.request, { ...plan, registering: true })) return handoffFailure("binding");
  const created = await context.bb.sdk.projects.create({
    name: plan.name, source: { type: "local_path", hostId: plan.hostId, path: plan.path },
  });
  return productSource(created, plan) ? created.id : handoffFailure("bb_project");
}

async function hostProduct(host: Host, target: RequestBranchTarget, input: Parameters<Host["prepareProduct"]>[1]) {
  const prepared = await host.prepareProduct(target, input);
  if (!prepared.ok) return handoffFailure("git");
  if ("path" in prepared.value) return prepared.value.path === input.path ? prepared.value : handoffFailure("directory");
  const { problem } = prepared.value;
  return problem === "directory" || problem === "git" ? handoffFailure(problem) : refused(operationError("source_invalid", { reason: problem }));
}

async function discardStage(host: Host, target: RequestBranchTarget, plan: Plan) {
  const temp = temporary(plan);
  if (temp === undefined) return { published: false };
  if (target.hostId !== plan.hostId) return handoffFailure("directory");
  return hostProduct(host, target, {
    path: plan.path, phase: "discard", temp,
    mayBePublished: plan.publishing === true || (plan.temp === undefined && plan.staged !== undefined),
  });
}

export async function reconsiderProduct(context: TransportsContext, host: Host, target: RequestBranchTarget, payload: Choice) {
  const plan = load(context, target.request);
  if (plan === undefined) return;
  const changed = plan.fingerprint !== fingerprint(payload);
  if (plan.registering) return changed ? handoffFailure("decision") : undefined;
  const discarded = await discardStage(host, target, plan);
  if ("status" in discarded) return discarded;
  if (discarded.published) return changed ? handoffFailure("decision") : undefined;
  const { staged: _staged, temp: _temp, publishing: _publishing, ...retry } = plan;
  const stored = changed ? forget(context, target.request) : save(context, target.request, retry);
  if (!stored) return handoffFailure("binding");
}

export async function discardStoppedProduct(context: TransportsContext, id: string, locate: () => Promise<RequestBranchTarget | undefined>) {
  const plan = load(context, id);
  if (plan === undefined || temporary(plan) === undefined || plan.project !== undefined) return;
  const target = await locate();
  if (target === undefined) return;
  const discarded = await discardStage(createRequestBranch(context.bb), target, plan);
  if (!("status" in discarded) && !discarded.published && !plan.registering) forget(context, id);
}

type Product = {
  readonly context: TransportsContext; readonly host: Host; readonly target: RequestBranchTarget;
  readonly interrupted: () => boolean; readonly source: string | undefined;
};

async function begin({ context, host, target, interrupted, source }: Product, plan: Plan) {
  const same = await sameProjects(context, plan).catch(() => undefined);
  if (interrupted()) return unknownOutcome();
  if (same === undefined) return handoffFailure("bb_project");
  if (same.length !== 0) return handoffFailure("directory");
  const checked = await hostProduct(host, target, { path: plan.path, source, phase: "check" });
  if ("status" in checked) return checked;
  if (interrupted()) return unknownOutcome();
  return save(context, target.request, plan) ? plan : handoffFailure("binding");
}

async function stage({ context, host, target, source, interrupted }: Product, plan: Plan) {
  if (interrupted()) return unknownOutcome();
  if (plan.staged !== undefined) return { ...plan, staged: plan.staged };
  const temp = join(dirname(plan.path), `.imperium-${randomUUID().replaceAll("-", "")}`);
  if (!save(context, target.request, { ...plan, temp })) return handoffFailure("binding");
  const made = await hostProduct(host, target, { path: plan.path, temp, source, phase: "stage" });
  if ("status" in made) {
    // Источник мог исчезнуть после проверки. Готового каталога нет, выбор ещё можно изменить.
    if (made.error?.code === "source_invalid") forget(context, target.request);
    return made;
  }
  if (made.staged?.temp !== temp) return handoffFailure("git");
  const ready = { ...plan, temp, staged: made.staged };
  return save(context, target.request, ready) ? ready : handoffFailure("binding");
}

async function productFacts({ context, host, target, interrupted }: Product, plan: Plan, project: string, text: string) {
  if (interrupted()) return unknownOutcome();
  const source = createProjectsRepoFactsSource(context.bb, { nodeId: context.nodeId });
  const facts = await source.collect({ nodeId: context.nodeId, bbProjectId: project, expectedSource: { path: plan.path, hostId: plan.hostId } });
  if (facts === undefined || "refused" in facts) return handoffFailure("binding");
  if (interrupted()) return unknownOutcome();
  const author = await host.author({ ...target, repository: plan.path });
  if (!author.ok) return handoffFailure("git");
  return { product: { name: plan.name, facts, text, author: author.value } };
}

async function finish(product: Product, plan: Plan, text: string) {
  const { context, target, interrupted } = product;
  if (interrupted()) return unknownOutcome();
  const ready = { ...plan, registering: true as const };
  const project = await registerProduct(product, plan).catch(() => handoffFailure("bb_project"));
  if (typeof project !== "string") return project;
  if (!save(context, target.request, { ...ready, project })) return handoffFailure("binding");
  return productFacts(product, ready, project, text);
}

export async function prepareProduct(
  context: TransportsContext, host: Host, target: RequestBranchTarget, name: string, payload: Choice, text: string, interrupted: () => boolean,
): Promise<Pick<ChoiceObservation, "product"> | Result> {
  const product = { context, host, target, interrupted, source: payload.choice === "fork" ? payload.source : undefined };
  const saved = load(context, target.request);
  if (saved !== undefined && saved.hostId !== target.hostId) return handoffFailure("directory");
  const plan = saved ?? await begin(product, { fingerprint: fingerprint(payload), path: productPath(context, target, name), name, hostId: target.hostId });
  if ("status" in plan) return plan;
  const ready = await stage(product, plan);
  if ("status" in ready) return ready;
  if (interrupted()) return unknownOutcome();
  if (!save(context, target.request, { ...ready, publishing: true })) return handoffFailure("binding");
  const published = await hostProduct(host, target, { path: ready.path, staged: ready.staged, phase: "publish" });
  if ("status" in published) return published;
  return finish(product, { ...ready, publishing: true }, text);
}
