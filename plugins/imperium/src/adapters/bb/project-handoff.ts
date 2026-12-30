import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
import { damagedChange } from "../../core/storage/applied-pipeline-change.ts";
import { z } from "zod";
import { operationError } from "../../core/application/errors.ts";
import { choiceOf, choiceWriteKey, needsDevelopment, readRunMeta, recordRunMeta, RUN_CHOICE_PAYLOAD, type Choice, type ChoiceObservation } from "../../core/application/ops/pipeline-choice.ts";
import type { Result } from "../../core/application/result.ts";
import { chosenResult, developmentBrief, type ChoiceMaterial } from "../../core/domain/project-choice.ts";
import { resultPath } from "../../core/orchestration/pipeline/result-file.ts";
import { discussionReport } from "../../core/orchestration/pipeline/reports.ts";
import { opponentStage } from "../../core/domain/pipeline-research.ts";
import { readRun, readVersion } from "../../core/orchestration/pipeline/store.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { refused, unknownOutcome } from "./panel.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { passes } from "./presence-gate.ts";
import { discardStoppedProduct, handoffFailure as failure, prepareProduct, reconsiderProduct } from "./project-handoff-product.ts";
import { createRequestBranch } from "./request-branch.ts";
import type { Prepared } from "./rpc.ts";

const COMMAND = "pipeline.run.choose";
const command = z.object({
  name: z.literal(COMMAND), command_id: z.string(), scope: z.object({ campaign: z.string() }),
  expected_rev: z.number(), payload: RUN_CHOICE_PAYLOAD,
});
type Command = z.output<typeof command>;
type Host = ReturnType<typeof createRequestBranch>;
type Place = NonNullable<Awaited<ReturnType<typeof choicePlace>>>;
type PendingWrite = { readonly shown: string; readonly digest: string };

const moved = () => refused(operationError("result_shown_changed"));

function targetName(title: string, id: string): string {
  const safe = title.normalize("NFC").replace(/[^\p{L}\p{N} ._-]/gu, "-").replace(/^[\s._-]+|[\s._-]+$/gu, "");
  return [...safe].slice(0, 80).join("").trimEnd() || `Проект-${id}`;
}

export async function choicePlace(context: TransportsContext, campaign: string) {
  const place = context.storage.uow.read((reader) => {
    const campaignRow = reader.get<{ title: string; project: string }>("SELECT title,project_id AS project FROM campaign WHERE id=?", [campaign]);
    const run = readRun(reader, campaign);
    if (campaignRow?.project == null || run?.version == null) return undefined;
    const binding = activeRequestBinding(reader, campaign, campaignRow.project, context.nodeId);
    if (binding === undefined) return undefined;
    const row = { ...campaignRow, bb: binding.bb_project_id };
    const version = readVersion(reader, run.pipeline_id, run.version);
    return version === undefined ? undefined : { ...row, result: resultPath(version, campaign) };
  });
  if (place === undefined) return undefined;
  const host = await projectMachine(context.bb, () => place.bb)(place.project);
  if (host === undefined || "refused" in host) return undefined;
  return { name: targetName(place.title, campaign), title: place.title, result: place.result, target: { hostId: host.hostId, repository: host.repository, request: campaign } };
}

export function choiceObjections(context: TransportsContext, id: string): string[] {
  return context.storage.uow.read((reader) => {
    const run = readRun(reader, id);
    if (run?.version == null) return [];
    const version = readVersion(reader, run.pipeline_id, run.version);
    const stage = version?.stages.find((one) => opponentStage(version, one));
    if (stage === undefined) return [];
    return discussionReport(reader, id, stage.key).objections.map(({ number, text }) => `№${number} — ${text}`);
  });
}

export async function visibleChoice(context: TransportsContext, { target, result }: Place) {
  const host = createRequestBranch(context.bb);
  const pending = context.storage.uow.read((reader) => readRunMeta<PendingWrite>(reader, choiceWriteKey(target.request)));
  if (pending !== undefined) {
    const read = await host.readProjectChoice(target, result, pending.shown);
    if (read.ok && read.value.head === pending.shown) return read;
    // Собственный итог уже записан, но команда не закрылась. Повтору нужен исходный показанный коммит.
    if (read.ok && read.value.parent === pending.shown && read.value.written !== null && sha256Hex(read.value.written) === pending.digest)
      return { ...read, value: { ...read.value, head: pending.shown } };
  }
  return host.readProjectChoice(target, result);
}

function stillWaiting(context: TransportsContext, sent: Command): boolean {
  return context.storage.uow.read(reader => {
    const run = readRun(reader, sent.scope.campaign);
    return run?.state === "waiting_owner" && run.wait_reason === "result_ready" && run.rev === sent.expected_rev
      && !damagedChange(reader, sent.scope.campaign);
  });
}

async function prepare(context: TransportsContext, sent: Command, cancelled: () => boolean): Promise<ChoiceObservation | Result> {
  const place = await choicePlace(context, sent.scope.campaign);
  if (place === undefined) return failure("result");
  const { target, result } = place;
  const { payload } = sent;
  const host = createRequestBranch(context.bb);
  const seen = await host.readProjectChoice(target, result, payload.shown_head);
  if (!seen.ok) return failure("result");
  if (seen.value.head !== payload.shown_head && seen.value.parent === null) return moved();
  if (seen.value.brief === null || seen.value.result === null) return failure("result");
  const material: ChoiceMaterial = { brief: seen.value.brief, objections: choiceObjections(context, target.request) };
  return prepareWithFiles(context, host, sent, place, material, seen.value, cancelled);
}

interface ShownFiles {
  readonly head: string;
  readonly parent: string | null;
  readonly result: string | null;
  readonly written: string | null;
}

function verifyDocuments(place: Place, payload: Choice, material: ChoiceMaterial, seen: ShownFiles) {
  const work = needsDevelopment(payload);
  const text = developmentBrief(place.target.request, payload, material, place.title);
  if (work && [...text].length > 16_000) return refused(operationError("text_too_large", { max: 16_000 }));
  const result = chosenResult(seen.result!, payload, material);
  if (result.length > 1_000_000) return failure("result");
  const current = seen.head === payload.shown_head;
  if (!current && (seen.parent !== payload.shown_head || seen.written !== result)) return moved();
  return { work, text, result, current };
}

const interrupted = (context: TransportsContext, sent: Command, cancelled: () => boolean) =>
  cancelled() || !stillWaiting(context, sent);

function choiceForDocuments(context: TransportsContext, payload: Choice, material: ChoiceMaterial) {
  const clean = cleanerOf(context.storage.uow);
  return {
    choice: { ...payload, note: clean?.text(payload.note) ?? payload.note, source: clean?.text(payload.source) ?? payload.source },
    material: { ...material, brief: clean?.text(material.brief) ?? material.brief },
  };
}

async function writeChoice(context: TransportsContext, host: Host, { target, result }: Place, shown: string, text: string) {
  const stored = context.storage.uow.run((tx) =>
    recordRunMeta(tx, choiceWriteKey(target.request), { shown, digest: sha256Hex(text) }, context.clock.now(), "project-handoff"),
  );
  if (!stored.ok) return failure("result");
  const written = await host.recordProjectChoice(target, shown, result, text);
  if (written.ok) return undefined;
  return written.error.code === "AdapterRejected" && written.error.originalDetail === "branch_moved" ? moved() : failure("result");
}

async function prepareWithFiles(
  context: TransportsContext, host: Host, sent: Command, place: Place,
  material: ChoiceMaterial, seen: ShownFiles, cancelled: () => boolean,
): Promise<ChoiceObservation | Result> {
  const { payload } = sent;
  const { target, name } = place;
  const clean = choiceForDocuments(context, payload, material);
  const docs = verifyDocuments(place, clean.choice, clean.material, seen);
  if ("status" in docs) return docs;
  const stopped = () => interrupted(context, sent, cancelled);
  if (stopped()) return unknownOutcome();
  const blocked = await reconsiderProduct(context, host, target, payload);
  if (blocked !== undefined) return blocked;
  if (stopped()) return unknownOutcome();
  const ready = docs.work ? await prepareProduct(context, host, target, name, payload, docs.text, stopped) : {};
  if ("status" in ready) return ready;
  if (stopped()) return unknownOutcome();
  const verified = { ...ready, shownHead: payload.shown_head };
  if (!docs.current) return verified;
  return await writeChoice(context, host, place, payload.shown_head, docs.result) ?? verified;
}

function writable(context: TransportsContext): boolean {
  const { outcome, mode } = context.status();
  return outcome === "ready" && mode === "normal" && context.reconciled();
}

export function createProjectHandoff() {
  const observed = new Map<string, ChoiceObservation>();
  const busy = new Set<string>();
  const cleanup = (context: TransportsContext, id: string) =>
    discardStoppedProduct(context, id, async () => (await choicePlace(context, id))?.target);
  return {
    observed: (commandId: string) => observed.get(commandId),
    stopping: (context: TransportsContext, next: Prepared): Prepared => async (raw, evidence, cancelled) => {
      const result = await next(raw, evidence, cancelled);
      const id = result.entity_refs.find((ref) => ref.type === "pipeline_run")?.id;
      if (id !== undefined && !busy.has(id)) await cleanup(context, id);
      return result;
    },
    prepare: (context: TransportsContext, next: Prepared): Prepared => async (raw, evidence, cancelled) => {
      const parsed = command.safeParse(raw);
      const execute = () => context.application.execute(raw, evidence);
      if (!parsed.success || !writable(context) || !passes(context, raw, parsed.data, evidence)) return withChild(context, execute());
      const sent = parsed.data;
      const id = sent.scope.campaign;
      if (busy.has(id)) return failure("decision");
      busy.add(id);
      const stopped = () => cancelled() || !writable(context);
      try {
        const ready = await prepare(context, sent, stopped);
        if ("status" in ready) return ready;
        observed.set(sent.command_id, ready);
        return withChild(context, await next(raw, evidence, stopped));
      } finally {
        observed.delete(sent.command_id);
        busy.delete(id);
        if (context.storage.uow.read((reader) => readRun(reader, id)?.state) === "stopped") await cleanup(context, id);
      }
    },
  };
}

function withChild(context: TransportsContext, result: Result): Result {
  const id = result.entity_refs[0]?.id;
  if (result.status !== "ok" || id === undefined) return result;
  const child = context.storage.uow.read((reader) => choiceOf(reader, id).links.childRunId);
  return { ...result, result: { child_run_id: child } } as Result;
}

export const projectHandoff = createProjectHandoff();
