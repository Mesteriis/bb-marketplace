import { projectCodeRef } from "./project-code-ref.ts";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRANCH_PREFIX, changes, KEPT_PREFIX, refuse, resolved, SHA, TIDY_PREFIX, type Git, type Place } from "./request-branch-git.ts";
import { occupied, same } from "./request-branch-disk.ts";

export interface Submission {
  readonly branch: string;
  readonly head: string;
  readonly accepted?: boolean;
}

export interface MergedResult {
  readonly defaultBranch: string;
  readonly head: string;
}

export type TidyRef = { readonly kind: "request" } & MergedResult
  | { readonly kind: "card"; readonly defaultBranch: string; readonly resultHead?: string } & Submission
  | { readonly kind: "attempt"; readonly defaultBranch: string; readonly resultHead?: string; readonly branch: string; readonly head: string };

const ref = (branch: string) => `refs/heads/${branch}`;
const outcome = <T extends "keep" | "in_use" | "missing" | "deleted">(status: T) => ({ ok: true as const, outcome: status });
const ancestor = async (git: Git, from: string, into: string) => {
  const { code } = await git(["merge-base", "--is-ancestor", from, into]);
  if (code !== 0 && code !== 1) return refuse("git_failed");
  return code === 0;
};
const direct = async (git: Git, name: string) => (await git(["symbolic-ref", "--quiet", name])).code === 1;

/** Отсутствие объекта за существующей ссылкой не закрывает задачу уборки. */
async function readableHead(git: Git, name: string): Promise<string | null> {
  const head = await resolved(git, name);
  if (head !== null) return head;
  const { code } = await git(["rev-parse", "--verify", "--quiet", name]);
  return code === 1 ? null : refuse("git_failed");
}

export async function tidyAttemptHead(place: Place, branch: string) {
  const git = place.git.repository;
  const name = projectCodeRef(branch);
  return { ok: true as const, head: await direct(git, name) ? await readableHead(git, name) : null };
}

const difference = (git: Git, base: string, head: string) => changes(async (args) => {
  const found = await git(args);
  return found.utf8 === false ? refuse("git_failed") : found;
}, ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-commit-id", base, head]);

/** После собственного слияния сверяем изменения карточки с деревом самой заявки, включая удаления и режимы. */
async function contentsIncluded(git: Git, head: string, into: string): Promise<boolean> {
  const base = await git(["merge-base", head, into]);
  const shared = base.stdout.trim();
  if (base.code !== 0 || !SHA.test(shared)) return false;
  const source = await difference(git, shared, head);
  const target = new Map((await difference(git, shared, into)).map((file) => [file.path, file]));
  return source.every(({ path, newMode, newId }) => {
    const file = target.get(path);
    return file?.newMode === newMode && file.newId === newId;
  });
}

async function resultOnDefault(git: Git, result: MergedResult): Promise<string | null> {
  const name = ref(result.defaultBranch);
  if (!await direct(git, name)) return null;
  const into = await readableHead(git, name);
  return into !== null && await ancestor(git, result.head, into) ? into : null;
}

export async function cardIncluded(place: Place, head: string, accepted: boolean, result?: MergedResult): Promise<boolean> {
  const git = place.git.repository;
  const included = async (into: string) => await ancestor(git, head, into) || (accepted && await contentsIncluded(git, head, into));
  const name = ref(place.branch);
  const request = await direct(git, name) ? await readableHead(git, name) : null;
  if (request !== null && await included(request)) return true;
  return result !== undefined && result.head !== request && await resultOnDefault(git, result) !== null && await included(result.head);
}

/** Git перечисляет даже ещё зарегистрированные копии. Отцепленная копия на том же коммите тоже удерживает ветку. */
async function inUse(git: Git, name: string, expected: string): Promise<boolean> {
  const { code, stdout } = await git(["worktree", "list", "--porcelain", "-z"]);
  if (code !== 0 || !stdout.startsWith("worktree ")) return refuse("git_failed");
  return stdout.split("\0\0").some((block) => {
    const fields = block.split("\0");
    return fields.some((field) => same(field) === same(`branch ${name}`)) || (fields.includes("detached") && fields.includes(`HEAD ${expected}`));
  });
}

const intention = (branch: string, head: string) =>
  `${TIDY_PREFIX}${createHash("sha256").update(same(branch)).digest("hex")}/${head}`;

/** Обе скрытые ссылки только создаются. Старое намерение исключает повторное удаление той же ветки на том же SHA. */
async function createOnce(git: Git, name: string, head: string): Promise<boolean> {
  if (!await direct(git, name)) return false;
  return (await git(["update-ref", "--no-deref", name, head, "0".repeat(head.length)])).code === 0;
}

export async function protectHead(git: Git, head: string): Promise<boolean> {
  const name = `${KEPT_PREFIX}${head}`;
  if (!await direct(git, name)) return false;
  const found = await resolved(git, name);
  if (found !== null) return found === head;
  return await createOnce(git, name, head) || (await direct(git, name) && await resolved(git, name) === head);
}

const MAX_JOURNAL = 200;
const MAX_JOURNAL_BYTES = 1024 * 1024;
const JOURNAL_LINE = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) .*> \d+ [+-]\d{4}(?:\t.*)?$/;

/**
 * SHA из журнала ветки, старые и новые. Файл читается сам: git молча отдаёт пустой журнал, когда прочитать его не может,
 * и не называет старый SHA записи. `null` — журнал есть, но прочитать его целиком нельзя.
 */
async function journal(repository: string, name: string): Promise<readonly string[] | null> {
  const directory = join(repository, ".git");
  if (await occupied(join(directory, "reftable"))) return null;
  const path = join(directory, "logs", name);
  if (!await occupied(path)) return [];
  const found = await lstat(path).catch(() => null);
  if (found === null || !found.isFile() || found.size > MAX_JOURNAL_BYTES) return null;
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [, before, after] = JOURNAL_LINE.exec(line) ?? [];
    if (before === undefined || after === undefined || before.length !== after.length) return null;
    seen.add(before).add(after);
  }
  return [...seen].filter((sha) => !/^0+$/.test(sha));
}

/** Журнал ветки исчезает вместе с ней: коммиты, которые из неё убрали, закрепляются так же, как вершина. */
async function protectJournal(place: Place, name: string, head: string): Promise<boolean> {
  const git = place.sure.repository;
  const seen = await journal(place.repository, name);
  if (seen === null || seen.length > MAX_JOURNAL) return false;
  for (const sha of seen) {
    // Git не собирает объекты, названные в журнале: не нашёлся — значит, недоступен, и терять к нему путь нельзя.
    if (await resolved(git, sha) === null) return false;
    if (!await ancestor(git, sha, head) && !await protectHead(git, sha)) return false;
  }
  return true;
}

async function checkWrite(place: Place, signal: AbortSignal): Promise<void> {
  if (!await place.configCurrent().catch(() => false)) return refuse("repo_config_changed");
  signal.throwIfAborted();
}

async function remove(place: Place, branch: string, expected: string, stillIncluded: () => Promise<boolean>, signal: AbortSignal) {
  const git = place.sure.repository;
  const name = ref(branch);
  const mark = intention(branch, expected);
  if (await resolved(git, mark) !== null) return outcome("keep");
  if (await inUse(git, name, expected)) return outcome("in_use");
  await checkWrite(place, signal);
  if (!await protectHead(git, expected) || !await protectJournal(place, name, expected)) return outcome("keep");
  if (!await createOnce(git, mark, expected)) return outcome("keep");
  if (!await stillIncluded()) return outcome("keep");
  await checkWrite(place, signal);
  // Журнал мог смениться после первого чтения, хотя вершина та же.
  if (!await protectJournal(place, name, expected)) return outcome("keep");
  if (!await direct(git, name) || await readableHead(git, name) !== expected) return outcome("keep");
  signal.throwIfAborted();
  // Git сам проверяет привязанные копии и незаконченные операции перед удалением.
  return outcome((await git(["branch", "-D", "--", branch])).code === 0 ? "deleted" : "keep");
}

async function refIncluded(place: Place, input: TidyRef): Promise<boolean> {
  if (input.kind === "request") return await resultOnDefault(place.git.repository, input) !== null;
  const result = input.resultHead === undefined ? undefined : { head: input.resultHead, defaultBranch: input.defaultBranch };
  if (input.kind === "card") return cardIncluded(place, input.head, input.accepted === true, result);
  if (await cardIncluded(place, input.head, false)) return true;
  const into = result === undefined ? null : await resultOnDefault(place.git.repository, result);
  return into !== null && await ancestor(place.git.repository, input.head, into);
}

export async function tidyRequestRef(place: Place, input: TidyRef, signal: AbortSignal) {
  const branch = input.kind === "request" ? place.branch : input.branch;
  if (same(branch) === same(input.defaultBranch) || (input.kind !== "request" && same(branch).startsWith(BRANCH_PREFIX))) return outcome("keep");
  const name = ref(branch);
  const { repository: git } = place.git;
  if (!await direct(git, name)) return outcome("keep");
  const current = await readableHead(git, name);
  if (current === null) return outcome("missing");
  if (current !== input.head) return outcome("keep");
  const included = () => refIncluded(place, input);
  return await included() ? remove(place, branch, input.head, included, signal) : outcome("keep");
}
