import { SCHEME_PIPELINE } from "../domain/project-scheme.ts";
// К8 (T1575, «Бэклог»): общая запись идеи из обычного треда или CLI. Сохраняет кампанию, черновик контракта и
// требование со своим источником и событиями журнала. Принять контракт, исправить и убрать может лишь владелец.
import { IDEAS_BINDING, IDEAS_PROJECT, ideasPipelines } from "./projects/ideas.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { PipelineRunsPort } from "../ports/pipeline-runs.ts";
import { sha256Hex } from "../storage/hash-chain.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { openCampaign, passed, type ContractCaller, type ContractTransitions } from "./ops/campaign.ts";
import { campaignBody, MAX_TEXT, MAX_TITLE } from "./ops/pipeline-run.ts";
import { reject } from "./ops/codes.ts";
import { INTRODUCTION_PIPELINE } from "../domain/introduction.ts";

/** Сколько идей из чата принимает один проект за час. */
export const IDEAS_PER_HOUR = 20;
const HOUR = 3_600_000;

export interface BacklogDeps {
  readonly nodeId: string;
  readonly runs: Pick<PipelineRunsPort<Tx>, "create">;
  readonly contract: Pick<ContractTransitions, "draft" | "addRequirement">;
  readonly newId: () => string;
}

export interface ChatIdeaDeps extends BacklogDeps {
  readonly allowsProject?: (reader: SqlReader, projectId: string) => boolean;
}

export interface ChatIdeaInput {
  readonly title: string;
  readonly text: string;
  /** Имя либо идентификатор проекта Империума — для треда без своего проекта; свой проект треда называть можно, чужой нельзя. */
  readonly project?: string | undefined;
  readonly bbProjectId: string;
  readonly threadId?: string | undefined;
  readonly now: number;
}

export type ChatIdeaRefusal = "title_invalid" | "text_invalid" | "project_unlinked" | "project_foreign" | "project_unknown" | "project_ambiguous" | "limit" | "no_pipeline" | "not_allowed";
/** `existing` — тот же тред уже записал этот текст в этот проект, и идея ещё в бэклоге: новой записи нет. */
export type ChatIdea =
  | { readonly ok: true; readonly runId: string; readonly projectName: string; readonly existing: boolean }
  | { readonly ok: false; readonly reason: ChatIdeaRefusal };

const filled = (value: string, max: number): boolean => /[^\s\p{Cc}\p{Cf}]/u.test(value) && [...value].length <= max;

interface Project {
  readonly id: string;
  readonly name: string;
}

const LINKED = `SELECT p.id, p.name FROM project p JOIN project_binding b ON b.project_id = p.id
  WHERE b.node_id = ? AND b.state = 'active' AND NOT ${IDEAS_BINDING}`;

const named = (one: Project, wanted: string): boolean =>
  one.id === wanted || one.name.toLocaleLowerCase("ru") === wanted.trim().toLocaleLowerCase("ru");

/** Проект треда без своего: по идентификатору, иначе по имени; только с действующей привязкой на этом узле. */
function chosen(tx: Tx, nodeId: string, wanted: string): Project | ChatIdeaRefusal {
  const all = tx.all<{ id: string; name: string }>(`SELECT id, name FROM project p WHERE NOT ${IDEAS_PROJECT}`);
  const byId = all.filter((one) => one.id === wanted);
  const found = byId.length > 0 ? byId : all.filter((one) => named(one, wanted));
  if (found.length === 0) return "project_unknown";
  if (found.length > 1) return "project_ambiguous";
  return tx.get<Project & object>(`${LINKED} AND p.id = ?`, [nodeId, found[0]!.id]) ?? "project_unlinked";
}

/** Куда ляжет идея: тред со своим проектом пишет только в него, без своего — в названный. */
function projectOf(tx: Tx, nodeId: string, { project, bbProjectId }: ChatIdeaInput): Project | ChatIdeaRefusal {
  const own = tx.get<Project & object>(`${LINKED} AND b.bb_project_id = ?`, [nodeId, bbProjectId]);
  if (own === undefined) return project === undefined ? "project_unlinked" : chosen(tx, nodeId, project);
  return project === undefined || named(own, project) ? own : "project_foreign";
}

/** Убранные идеи в счёт тоже идут: запись об источнике остаётся. */
const recent = (tx: Tx, projectId: string, now: number): number => tx.get<{ n: number }>(
  "SELECT COUNT(*) AS n FROM meta m JOIN campaign c ON m.key = 'idea:' || c.id WHERE c.project_id = ? AND m.created_at > ?", [projectId, now - HOUR],
)!.n;

/** «Разработка», а без неё — самый давний живой конвейер. */
export function pipelineFor(tx: Tx): string | undefined {
  const special = new Set(ideasPipelines(tx));
  return tx.all<{ id: string }>(
    "SELECT id FROM pipeline WHERE state = 'active' ORDER BY id = 'development' DESC, created_at, id",
  ).find(({ id }) => id !== INTRODUCTION_PIPELINE && id !== SCHEME_PIPELINE && !special.has(id))?.id;
}

/** Отпечаток текста: пробелы, переносы и регистр идею не меняют. Сам текст в пометке не повторяется. */
const printOf = (text: string): string => sha256Hex(text.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru"));

/** Идея этого треда в этом проекте с тем же текстом, пока она в бэклоге. */
const written = (tx: Tx, by: string, projectId: string, print: string) => tx.get<{ runId: string }>(
  `SELECT r.campaign_id AS runId FROM meta m JOIN pipeline_run r ON m.key = 'idea:' || r.campaign_id JOIN campaign c ON c.id = r.campaign_id
    WHERE m.created_by = ? AND c.project_id = ? AND r.state = 'backlog' AND json_extract(m.value, '$.print') = ?`, [by, projectId, print],
);

/** Черновик и требование записаны на источник идеи; переходы остаются в журнале. */
function draftContract(tx: Tx, deps: BacklogDeps, id: string, body: ReturnType<typeof campaignBody>, actor: ContractCaller["actor"], now: number): void {
  const caller = (expectedRev: number): ContractCaller => ({
    campaignId: id, expectedRev, now, actor,
    event: { id: deps.newId(), originNodeId: deps.nodeId, correlationId: `idea:${id}` },
  });
  const revision = deps.newId();
  const { rev } = tx.get<{ rev: number }>("SELECT rev FROM campaign WHERE id = ?", [id])!;
  const drafted = passed(deps.contract.draft(tx, caller(rev), { id: revision }, body.contract));
  passed(deps.contract.addRequirement(tx, caller(drafted.campaignRev), { id: deps.newId() }, { draft_id: revision, ...body.requirement }));
}

/** Источник текста отдельно от факта правки. Отсутствие записи означает заявку владельца. */
export function ideaTextOrigin(reader: SqlReader, runId: string): "owner" | "agent" | "edited" | "review" {
  const idea = reader.get<{ key: string; rewritten: number | null }>("SELECT key, json_extract(value, '$.rewritten') AS rewritten FROM meta WHERE key IN (?, ?) ORDER BY key LIMIT 1", [`idea:${runId}`, `review-idea:${runId}`]);
  if (idea === undefined) return "owner";
  if (idea.key.startsWith("review-idea:")) return "review";
  return idea.rewritten === 1 ? "edited" : "agent";
}

/** Владелец изменил текст идеи из чата; источник сохраняется. */
export const ownerRewrote = (tx: Tx, runId: string, now: number): void =>
  void tx.run("UPDATE meta SET value = json_set(value, '$.rewritten', 1), updated_at = ? WHERE key IN (?, ?)", [now, `idea:${runId}`, `review-idea:${runId}`]);

export function writeBacklog(
  tx: Tx, deps: BacklogDeps,
  input: { projectId: string; title: string; text: string; pipeline: string; actor: ContractCaller["actor"]; now: number },
): string {
  const { projectId, title, text, pipeline, actor, now } = input;
  const id = deps.newId();
  const written = openCampaign(tx, { id, project: projectId, title, goal: text, by: actor.id, now });
  draftContract(tx, deps, id, campaignBody(written.title, written.goal), actor, now);
  deps.runs.create(tx, { campaign_id: id, pipeline_id: pipeline, branch: `imperium/${id}` }, { actor: actor.id, now });
  return id;
}

export function addOwnerWish(tx: Tx, deps: ChatIdeaDeps, input: { projectId: string; text: string; now: number; owner: string }): string {
  const pipeline = pipelineFor(tx) ?? reject("pipeline_not_found");
  return writeBacklog(tx, deps, {
    ...input, pipeline, title: [...input.text].slice(0, MAX_TITLE).join(""), actor: { kind: "user", id: input.owner },
  });
}

export function addChatIdea(tx: Tx, deps: ChatIdeaDeps, input: ChatIdeaInput): ChatIdea {
  const no = (reason: ChatIdeaRefusal): ChatIdea => ({ ok: false, reason });
  if (!filled(input.title, MAX_TITLE)) return no("title_invalid");
  if (!filled(input.text, MAX_TEXT)) return no("text_invalid");
  const thread = input.threadId === undefined ? undefined : { nodeId: deps.nodeId, threadId: input.threadId };
  const by = thread === undefined ? "cli-unverified" : `thread:${thread.nodeId}:${thread.threadId}`;
  const project = projectOf(tx, deps.nodeId, input);
  if (typeof project === "string") return no(project);
  if (deps.allowsProject?.(tx, project.id) === false) return no("not_allowed");
  const print = printOf(input.text);
  // Повтор — раньше предела и конвейера: уже записанное не тратит ни часа, ни места.
  const known = written(tx, by, project.id, print);
  if (known !== undefined) return { ok: true, runId: known.runId, projectName: project.name, existing: true };
  if (recent(tx, project.id, input.now) >= IDEAS_PER_HOUR) return no("limit");
  const pipeline = pipelineFor(tx);
  if (pipeline === undefined) return no("no_pipeline");
  const id = writeBacklog(tx, deps, { projectId: project.id, title: input.title, text: input.text, now: input.now, pipeline, actor: { kind: "agent", id: by } });
  // По этой записи доска показывает «из чата» и ссылку на тред, а повтор вызова узнаёт прежнюю идею.
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)",
    [`idea:${id}`, JSON.stringify({ thread, print }), input.now, input.now, by]);
  return { ok: true, runId: id, projectName: project.name, existing: false };
}
