import type { RunRequirements } from "../../core/domain/requirement-proof.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import { createRequestBranch } from "./request-branch.ts";
// К8 (T1575): чтения заявок конвейера для панели. Право — `task.view` проекта заявки; чужая неотличима от отсутствующей.
import { z } from "zod";
import type { createPipelineForecastService } from "../../core/application/forecast/pipeline-service.ts";
import { modelOfferOf } from "../../core/application/pipeline-model-retry.ts";
import type { ModelCatalog } from "../../core/ports/roster.ts";
import { readCardsView } from "../../core/application/view/pipeline-board.ts";
import { readChanges } from "../../core/application/view/pipeline-changes-read.ts";
import { readCardReviewFindings, readRunView, readRunsView, type ProjectReadFilter } from "../../core/application/view/pipeline-read.ts";
import { INVALID_INPUT } from "../../core/application/view/journal-read.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { RpcMethod } from "./panel.ts";
import { choiceObjections, choicePlace, visibleChoice } from "./project-handoff.ts";
import { productPath } from "./project-handoff-product.ts";
import { activeWorkspaceProjects, readWorkspaceGroups } from "./workspace-groups.ts";

const projectFilter = { projectId: z.string().optional(), projectIds: z.array(z.string()).optional() };
const Runs = z.strictObject({ ...projectFilter, pipelineId: z.string().optional() });
const Run = z.strictObject({ runId: z.string(), proofKey: z.string().min(1).max(512).optional(), findingsFor: z.string().min(1).max(128).optional() })
  .refine(({ proofKey, findingsFor }) => proofKey === undefined || findingsFor === undefined);
const Changed = z.strictObject({ since: z.number().int().min(0).nullable() });
const Cards = z.strictObject(projectFilter);
const Groups = z.strictObject({});

async function readChoicePreview(context: TransportsContext, runId: string) {
  const place = await choicePlace(context, runId);
  if (place === undefined) return null;
  const read = await visibleChoice(context, place);
  if (!read.ok) return null;
  const { head, brief, compare, trial } = read.value;
  return {
    head,
    material: brief === null ? null : {
      brief, compare, trial, objections: choiceObjections(context, runId),
      productPath: productPath(context, place.target, place.name),
    },
  };
}

const MODEL_OFFER_MS = 3_000;
type ReadModels = (signal?: AbortSignal) => Promise<ModelCatalog | null>;

const modelWait = (card: { waiting: { params: Readonly<Record<string, unknown>> | null } | null }): boolean =>
  card.waiting?.params?.code === "model_unavailable";

async function withModelOffers(
  context: TransportsContext, load: (reader: SqlReader) => ReturnType<typeof readRunView>,
  runId: string, models: ReadModels,
) {
  const catalog = await models(AbortSignal.timeout(MODEL_OFFER_MS));
  return context.storage.uow.read((reader) => {
    const current = load(reader);
    if (current === undefined) return undefined;
    const cards = current.cards.map((card) => modelWait(card) ? { ...card, ...modelOfferOf(reader, runId, card.cardId, catalog) } : card);
    return { ...current, cards };
  });
}

export type ReadForecasts = ReturnType<typeof createPipelineForecastService>["read"];

type Permitted = (reader: SqlReader, name: string, projectId: string) => boolean;

export function pipelineReads(
  context: TransportsContext, permitted: Permitted, models: ReadModels = async () => null, forecasts?: ReadForecasts,
): Record<"view.runs" | "view.run" | "view.forecasts" | "view.changes" | "view.cards" | "view.groups", RpcMethod> {
  const read = <T>(
    schema: z.ZodType<T>, name: string, run: (reader: SqlReader, request: T, allowed: (project: string) => boolean) => unknown,
    beforeRead?: (request: T) => unknown,
  ): RpcMethod => (input) => {
    const request = schema.safeParse(input);
    if (!request.success) return INVALID_INPUT;
    return beforeRead?.(request.data)
      ?? context.storage.uow.read((reader) => run(reader, request.data, (project) => permitted(reader, name, project)));
  };
  const readProjects = <T extends ProjectReadFilter>(
    schema: z.ZodType<T>, name: string, run: (
      reader: SqlReader, filter: T, allowed: (id: string) => boolean, groupMember?: (id: string) => boolean,
    ) => unknown,
    empty?: () => unknown,
  ): RpcMethod => read(schema, name, (reader, filter, allowed) => {
    const active = filter.projectIds?.length
      ? new Set(activeWorkspaceProjects(reader, context.nodeId).map(({ projectId }) => projectId)) : undefined;
    const checked = new Map<string, boolean>();
    return { ok: true, value: run(reader, filter, (id) => {
      if (!checked.has(id)) checked.set(id, allowed(id));
      return checked.get(id) === true;
    }, active && ((id) => active.has(id))) };
  }, (filter) => {
    if (filter.projectIds === undefined) return undefined;
    if (filter.projectId !== undefined) return { ok: false, code: "invalid_payload" };
    if (filter.projectIds.length === 0 && empty) return { ok: true, value: empty() };
    return undefined;
  });
  return {
    "view.forecasts": (input, signal) => forecasts?.(input, (reader, project) => permitted(reader, "view.forecasts", project), signal)
      ?? { ok: false, code: "forecast_unavailable" },
    "view.groups": async (input, signal) => Groups.safeParse(input).success
      ? { ok: true, value: await readWorkspaceGroups(context, (reader, project) => permitted(reader, "view.groups", project), signal) }
      : INVALID_INPUT,
    "view.runs": readProjects(Runs, "view.runs", (reader, filter, allowed, member = () => true) =>
      readRunsView(reader, filter, (id) => member(id) && allowed(id)), () => ({ runs: [] })),
    "view.run": async (input) => {
      const request = Run.safeParse(input);
      if (!request.success) return INVALID_INPUT;
      const { runId, findingsFor } = request.data;
      if (findingsFor !== undefined) return context.storage.uow.read(reader => {
        const value = readCardReviewFindings(reader, runId, findingsFor, project => permitted(reader, "view.run", project));
        return value === undefined ? { ok: false, code: "not_found" } : { ok: true, value };
      });
      const load = (reader: SqlReader) => readRunView(reader, runId, (project) => permitted(reader, "view.run", project), context.clock.now());
      if (request.data.proofKey !== undefined) return proofCommit(context, load, runId, request.data.proofKey);
      const shown = context.storage.uow.read(load);
      if (shown === undefined) return { ok: false, code: "not_found" };
      const value = shown.cards.some(modelWait) ? await withModelOffers(context, load, runId, models) : shown;
      if (value === undefined) return { ok: false, code: "not_found" };
      const { waiting, resultHead } = value.run;
      if (resultHead === null || !waiting?.actions.includes("choose")) return { ok: true, value };
      const current = await readChoicePreview(context, runId);
      return { ok: true, value: { ...value, run: { ...value.run, resultHead: current?.head ?? resultHead, projectChoice: current?.material ?? null } } };
    },
    "view.cards": readProjects(Cards, "view.cards", (reader, filter, allowed, groupMember) =>
      readCardsView(reader, filter, allowed, { now: context.clock.now(), groupMember })),
    "view.changes": read(Changed, "view.changes", (reader, { since }, allowed) => ({ ok: true, value: readChanges(reader, since, allowed) })),
  };
}

// Никогда не принимаем от панели адрес репозитория, ветку или SHA.
async function proofCommit(context: TransportsContext, load: (reader: SqlReader) => ReturnType<typeof readRunView>,
  runId: string, key: string) {
  const missing = { ok: false, code: "not_found" };
  const authorized = (reader: SqlReader) => {
    const view: {requirements?: RunRequirements; run: {runId:string}} | undefined = load(reader);
    const req = view?.requirements;
    if (view?.run.runId !== runId || req?.status !== "available" || req.mode !== "snapshot") return;
    if (key === "summary:result") return req.resultHead;
    if (key === "summary:checked") return req.checkedHead;
    const heads = new Set(req.rows.flatMap(row => row.evidence.filter(e => e.proofKey === key).map(e => e.sha)));
    return heads.size === 1 ? [...heads][0] : undefined;
  };
  const sha = context.storage.uow.read(authorized);
  if (!sha || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) return missing;
  const place = await choicePlace(context, runId);
  if (!place) return missing;
  const read = await createRequestBranch(context.bb).readProofCommit(place.target, sha);
  if (!read.ok || read.value.sha !== sha) return missing;
  const {subject,parent,files,truncated} = read.value;
  return context.storage.uow.read(reader => {
    if (authorized(reader) !== sha) return missing;
    const fields = {subject, files};
    return {ok:true, value:{sha,parent,truncated,...(cleanerOf(reader)?.text(fields) ?? fields)}};
  });
}
