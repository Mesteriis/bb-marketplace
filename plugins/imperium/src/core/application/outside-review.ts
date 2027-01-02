import type { OutsideFinding } from "../domain/review-finding.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { knownReviewPrint, linkReviewIdea } from "../storage/review-ideas.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import { pipelineFor, writeBacklog, type BacklogDeps } from "./chat-idea.ts";
import type { OperationContext } from "./registry.ts";

const OUTSIDE_LIMIT = 20;
const normalize = (value: string): string => value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("ru");

export type RecordOutside = (ctx: OperationContext, taskId: string, findings: readonly OutsideFinding[] | undefined) => void;

export function recordOutsideFindings(ctx: OperationContext, deps: BacklogDeps, taskId: string, findings: readonly OutsideFinding[] | undefined): void {
  if (!findings?.length) return;
  const { tx, now, actor } = ctx;
  const run = tx.get<{ id: string; project: string; title: string; pipeline: string; created: number }>(`
    SELECT r.campaign_id AS id, c.project_id AS project, c.title, r.pipeline_id AS pipeline, r.outside_count AS created
    FROM pipeline_card p JOIN pipeline_run r ON r.campaign_id=p.campaign_id JOIN campaign c ON c.id=r.campaign_id
    WHERE p.task_id=? AND c.project_id IS NOT NULL AND r.state IN ('running','paused','waiting_owner')`, [taskId]);
  if (!run) return;
  const pipeline = pipelineFor(tx) ?? run.pipeline;
  const cleaner = cleanerOf(tx);
  let created = run.created;
  let omitted = 0;
  const seen = new Set<string>();
  for (const raw of findings) {
    const { title, place, why } = cleaner?.text(raw) ?? raw;
    const print = sha256Hex(canonicalJson(["outside", normalize(title), normalize(place)]));
    if (seen.has(print) || knownReviewPrint(tx, run.project, print)) continue;
    seen.add(print);
    if (created >= OUTSIDE_LIMIT) {
      omitted++;
      continue;
    }
    const ideaId = writeBacklog(tx, deps, { projectId: run.project, pipeline, title, now, actor: { ...actor },
      text: `Заявка «${run.title}».\nМесто: ${place}\nПочему вне заявки: ${why}` });
    linkReviewIdea(tx, { ideaId, projectId: run.project, prints: [print], origin: { runId: run.id, cardId: taskId }, now, by: actor.id });
    created++;
  }
  if (created !== run.created || omitted > 0) tx.run(
    "UPDATE pipeline_run SET outside_count=?, outside_omitted=outside_omitted+? WHERE campaign_id=?", [created, omitted, run.id]);
}
