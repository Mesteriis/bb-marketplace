import type { SchemeChange } from "../domain/project-scheme.ts";
import { changesOf, type SchemeConflict } from "../domain/scheme-proposal.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { knownReviewPrint, linkReviewIdea } from "../storage/review-ideas.ts";
import { proposalDiff } from "../storage/project-scheme.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { pipelineFor, writeBacklog, type BacklogDeps } from "./chat-idea.ts";
import { MAX_TITLE } from "./ops/pipeline-run.ts";

function partsText(parts: readonly string[]): string {
  const signs = [...parts.join(", ")];
  return signs.length <= 4_000 ? signs.join("") : signs.slice(0, 3_999).join("") + "…";
}

function requestedChange(title: string, change: SchemeChange | undefined): readonly string[] {
  switch (change?.op) {
    case "put_block": return [`Предложение: ${title}.`, ...(change.block.purpose ? [`Назначение: ${change.block.purpose}.`] : []),
      ...(change.block.parts.length ? [`Части: ${partsText(change.block.parts)}.`] : [])];
    case "drop_block": return [`Предложение: убрать блок ${title}.`];
    case "put_rule": return [`Предложение: ${change.rule.state === "allowed" ? "разрешить" : "запретить"} связь ${title}.`];
    case "drop_rule": return [`Предложение: убрать правило связи ${title}.`];
    default: return [];
  }
}

function conflictText(request: string, { place, title }: SchemeConflict, change: SchemeChange | undefined, why: string | undefined): string {
  const block = place.startsWith("block:");
  const lines = block ? [`Блок: ${place.slice(6)}.`] : [`Связь: ${title}.`];
  const reason = place === "scheme" ? title : block ? "блок уже изменён в принятой схеме" : "правило уже изменено в принятой схеме";
  return [`Заявка «${request}».`, ...(place === "scheme" ? [] : lines), ...requestedChange(title, change),
    ...(why ? [`Обоснование: ${why}.`] : []), `Причина: ${reason}.`].join("\n");
}

/** Конфликт хранится вместе с закрытием заявки и получает обычный черновик бэклога. */
export function recordSchemeConflictIdeas(tx: Tx, deps: BacklogDeps, runId: string, conflicts: readonly SchemeConflict[] | void, now: number): void {
  if (!conflicts?.length) return;
  const run = tx.get<{ title: string; project_id: string | null; pipeline_id: string }>(
    "SELECT c.title, c.project_id, r.pipeline_id FROM campaign c JOIN pipeline_run r ON r.campaign_id=c.id WHERE c.id=?", [runId]);
  if (!run?.project_id) return;
  const projectId = run.project_id;
  const pipeline = pipelineFor(tx) ?? run.pipeline_id;
  const draft = proposalDiff(tx, runId);
  const changes = draft ? changesOf(draft.diff, draft.reasons) : [];
  const byPlace = new Map(draft?.ids.map((place, index) => [place, changes[index]]));
  const summary = tx.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE campaign_id=? AND kind='summary' ORDER BY round DESC LIMIT 1", [runId]);
  const actor = { kind: "agent" as const, id: "pipeline" };
  for (const conflict of conflicts) {
    const print = sha256Hex(canonicalJson(["scheme-conflict", runId, conflict.place, conflict.title]));
    if (knownReviewPrint(tx, projectId, print)) continue;
    const title = [...`Конфликт схемы: ${conflict.title}`].slice(0, MAX_TITLE).join("");
    const text = conflictText(run.title, conflict, byPlace.get(conflict.place), draft?.reasons[conflict.place]);
    const ideaId = writeBacklog(tx, deps, { projectId, pipeline, title, text, actor, now });
    linkReviewIdea(tx, { ideaId, projectId, now, by: actor.id, prints: [print], origin: { runId, cardId: summary?.task_id ?? runId } });
  }
}
