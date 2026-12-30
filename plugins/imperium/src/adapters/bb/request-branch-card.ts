// К3 (T1575): фиксация работы карточки своим git в рабочей копии треда. Текст коммита даёт код, не модель; обработчики не
// запускаются, подпись не запрашивается. Копия принадлежит агенту, поэтому ей верят не больше, чем репозиторию.
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { servicePlace } from "../../core/domain/service-paths.ts";
import { cardExcludes, junkFiles, UNIGNORED, type CardExcludes } from "./card-excludes.ts";
import { addPaths, changedNames, namedUntracked, pathsInTree, removedServiceFiles } from "./card-service-files.ts";
import { RepoGitRefused } from "./projects-repo-facts-host.ts";
import { occupied } from "./request-branch-disk.ts";
import { cardIncluded, type MergedResult, type Submission } from "./request-branch-tidy.ts";
import type { QualityToolContext } from "./quality-source.ts";
import { testDisabled } from "./tester-disable.ts";
import { bounded, changes, chunked, filtered, IDENTITY, IN_PROGRESS, listed, refuse, resolved, SHA, worktrees, type Copy, type Git, type Identity, type Place } from "./request-branch-git.ts";

const absent = (error: NodeJS.ErrnoException): undefined => (error.code === "ENOENT" ? undefined : refuse("worktree_outside"));
const real = (path: string): Promise<string | undefined> => realpath(path).catch(() => undefined);
const contents = (path: string): Promise<string | undefined> => readFile(path, "utf8").catch(absent);

/** Связанная рабочая копия этого репозитория: записана у него и сама указывает на свой служебный каталог в нём. */
async function copyAt(place: Place, path: string): Promise<Copy> {
  const directory = (await real(path)) ?? refuse("worktree_outside");
  const [, ...linked] = await worktrees(place.git.repository);
  const registered = await Promise.all(linked.map((copy) => real(copy.path)));
  if (directory === place.repository || !registered.includes(directory)) return refuse("worktree_outside");
  const named = /^gitdir: (.+)\n?$/.exec((await contents(join(directory, ".git"))) ?? "")?.[1];
  const gitDirectory = named === undefined ? undefined : await real(named);
  if (gitDirectory === undefined || !gitDirectory.startsWith(`${join(place.repository, ".git", "worktrees")}${sep}`)) return refuse("worktree_outside");
  // Обратная ссылка: копия не выдаёт себя за другую того же репозитория.
  const back = (await contents(join(gitDirectory, "gitdir")))?.trim();
  if (back === undefined || (await real(back)) !== join(directory, ".git")) return refuse("worktree_outside");
  await place.git.checkCopySettings(join(gitDirectory, "config.worktree"));
  return { directory, gitDirectory };
}

const GITLINK = "160000";
/** Неслитые записи `status`: конфликт без разрешения, в том числе без `MERGE_HEAD` (после `stash pop`). */
const UNMERGED = /^(?:DD|AU|UD|UA|DU|AA|UU) /;
/** Открывающая и закрывающая метки. Строка из одних `=` бывает и подчёркиванием заголовка. */
const MARKER = "-G^(<<<<<<<|>>>>>>>)( |$)";

/** Границы блока должны быть новыми; разделитель Git мог сопоставить со старой строкой. */
function hasConflict(content: string, added: ReadonlySet<number>): boolean {
  const blocks: { added: boolean; divided: boolean }[] = [];
  for (const [index, line] of content.split("\n").entries()) {
    if (/^<<<<<<<(?: |\r?$)/.test(line)) blocks.push({ added: added.has(index + 1), divided: false });
    else if (/^=======\r?$/.test(line)) {
      const current = blocks.at(-1);
      if (current) current.divided = true;
    } else if (/^>>>>>>>(?: |\r?$)/.test(line)) {
      const current = blocks.pop();
      if (current?.added && current.divided && added.has(index + 1)) return true;
    }
  }
  return false;
}

async function checkedMarkers(git: Git, base: string, path: string): Promise<Set<number>> {
  const checked = await git(["diff", "--cached", "--check", "--text", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", path]);
  if (checked.code !== 0 && checked.code !== 2) return refuse("git_failed");
  return new Set([...checked.stdout.matchAll(/:(\d+): leftover conflict marker$/gm)].map((hit) => Number(hit[1])));
}

async function binaryDiff(git: Git, base: string, path: string): Promise<boolean> {
  const { code, stdout } = await git(["diff", "--cached", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", path]);
  if (code !== 0) return refuse("git_failed");
  return stdout.startsWith("-\t-\t");
}

/** Git пропускает двоичное в `--check` даже с `--text`; номера новых строк берём из патча. */
async function textMarkers(git: Git, base: string, path: string): Promise<Set<number>> {
  const { code, stdout } = await git(["diff", "--cached", "--unified=0", "--text", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", path]);
  if (code !== 0) return refuse("git_failed");
  const added = new Set<number>();
  let number = 0;
  for (const line of stdout.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) number = Number(hunk[1]);
    else if (line.startsWith("diff --git ")) number = 0;
    else if (number > 0 && /^[+ ]/.test(line)) {
      if (/^\+(?:(?:<<<<<<<|>>>>>>>)(?: |\r?$)|=======\r?$)/.test(line)) added.add(number);
      number += 1;
    }
  }
  return added;
}

async function indexedConflict(git: Git, base: string, path: string, blob: string): Promise<boolean> {
  const checked = await checkedMarkers(git, base, path);
  if (checked.size === 0 && !await binaryDiff(git, base, path)) return false;
  // При нечитаемом содержимом оставляем прежний отказ по добавленной метке.
  const indexed = await git(["cat-file", "blob", blob]).catch((error: unknown) => {
    if (error instanceof RepoGitRefused && ["git_failed", "git_output_too_large", "git_timeout"].includes(error.reason)) return null;
    throw error;
  });
  // Текстовый режим нужен для атрибутов Git; нулевой байт выдаёт двоичное содержимое.
  if (indexed?.stdout.includes("\0")) return false;
  const added = checked.size > 0 ? checked : await textMarkers(git, base, path);
  if (added.size === 0) return false;
  return indexed === null || indexed.code !== 0 || indexed.utf8 === false || hasConflict(indexed.stdout, added);
}

/** Почему сделанное в копии фиксировать нельзя: карточка возвращается автору с этим исходом. */
interface Unfit {
  readonly outcome: "nested_repository" | "conflict_markers";
  readonly files: readonly string[];
}

/** Видно до `add`: неслитые файлы и неотслеживаемые каталоги со своим репозиторием (без коммитов `add` на них падает). */
async function unfitBeforeAdd(copy: Copy, entries: readonly string[]): Promise<Unfit | undefined> {
  const unmerged = entries.filter((entry) => UNMERGED.test(entry)).map((entry) => entry.slice(3));
  if (unmerged.length > 0) return { outcome: "conflict_markers", files: unmerged };
  const nested: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith("?? ") && entry.endsWith("/") && (await occupied(join(copy.directory, entry.slice(3), ".git")))) nested.push(entry.slice(3));
  }
  return nested.length > 0 ? { outcome: "nested_repository", files: nested } : undefined;
}

/** Всё, что карточка несёт сверх ветки заявки, — по индексу: и добавленное сейчас, и зафиксированное самим агентом. */
async function unfitInIndex(git: Git, base: string, removed: ReadonlySet<string>): Promise<Unfit | undefined> {
  const list = (await changes(git, ["diff", "--cached", "--raw", "--no-abbrev", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", base]))
    .filter(({ path }) => !removed.has(path));
  const linked = list.filter((change) => change.newMode === GITLINK && change.oldMode !== GITLINK).map((change) => `${change.path}/`);
  if (linked.length > 0) return { outcome: "nested_repository", files: linked };
  const suspects = await chunked(list.map(({ path }) => path), (chunk) =>
    listed(git, ["diff", "--cached", "--name-only", "-z", "--text", "--no-renames", "--no-ext-diff", "--no-textconv", MARKER, base, "--", ...chunk]));
  const blobs = new Map(list.filter(({ status }) => status !== "D").map(({ path, newId }) => [path, newId]));
  const marked: string[] = [];
  for (const path of suspects) {
    const blob = blobs.get(path);
    if (blob !== undefined && await indexedConflict(git, base, path, blob)) marked.push(path);
  }
  return marked.length > 0 ? { outcome: "conflict_markers", files: marked } : undefined;
}

/** Что карточка уже получила из ветки заявки; ветки нет — только незафиксированное. */
async function sharedWithRequest(place: Place, git: Git, at: string): Promise<string> {
  const request = await resolved(place.git.repository, `refs/heads/${place.branch}`);
  if (request === null) return at;
  const { code, stdout } = await git(["merge-base", request, at]);
  return code === 0 ? stdout.trim() : at;
}

/** Родитель первого собственного коммита: слияние свежей ветки заявки не меняет точку ответвления. */
async function cardOrigin(git: Git, at: string, shared: string, since: string | undefined): Promise<string> {
  if (since !== undefined) {
    if ((await git(["merge-base", "--is-ancestor", since, at])).code !== 0) return refuse("source_missing");
    return since;
  }
  if (shared === at) return shared;
  const { code, stdout } = await git(["rev-list", "--first-parent", "--parents", at, "--not", shared]);
  const parent = stdout.trim().split("\n").at(-1)?.split(" ")[1];
  if (code !== 0 || parent === undefined || !SHA.test(parent)) return refuse("git_failed");
  return parent;
}

const underway = async (copy: Copy): Promise<boolean> => {
  for (const name of IN_PROGRESS) if (await lstat(join(copy.gitDirectory, name)).then(() => true, () => false)) return true;
  return false;
};

async function hasUnmergedHead(place: Place, git: Git, submission?: Submission, result?: MergedResult): Promise<boolean> {
  const head = await resolved(git, "HEAD");
  if (head === null) return true;
  if (submission === undefined) return !await cardIncluded(place, head, false, result);
  const ref = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (ref.code !== 0 || ref.stdout.trim() !== `refs/heads/${submission.branch}` || head !== submission.head) return true;
  return !await cardIncluded(place, head, submission.accepted === true, result);
}

function leftoverCount(entries: readonly string[], index: readonly string[]): number {
  const tracked = [...index.map((entry) => entry.slice(entry.indexOf("\t") + 1)),
    ...entries.filter((entry) => !entry.startsWith("?? ")).map((entry) => entry.slice(3))];
  const occupied = new Set(tracked.map((path) => servicePlace(path)));
  const files = entries.filter((entry) => {
    if (!entry.startsWith("?? ")) return true;
    const service = servicePlace(entry.slice(3));
    return service === null || !service.endsWith("/") || occupied.has(service);
  });
  return new Set(files.map((entry) => entry.slice(3))).size;
}

/** Уборка только читает статус и счётчик. Если Git скрывает часть рабочей копии, её нельзя считать чистой. */
export async function inspectCardCopy(place: Place, path: string, submission?: Submission, result?: MergedResult) {
  const copy = await copyAt(place, path);
  if (await underway(copy)) return refuse("git_failed");
  const git = place.git.card(copy);
  const index = await listed(git, ["ls-files", "-v", "--stage", "-z"]);
  if (index.some((entry) => /^[a-zS] |^. 160000 /.test(entry))) return refuse("git_failed");
  const entries = await listed(git, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"]);
  return { ok: true as const, files: leftoverCount(entries, index), unmerged: await hasUnmergedHead(place, git, submission, result) };
}

/** Кладёт сделанное в копии в индекс; ответ — почему это фиксировать нельзя. */
async function stage(git: Git, copy: Copy, entries: readonly string[], base: string, removed: ReadonlySet<string>, forced: readonly string[]) {
  const early = await unfitBeforeAdd(copy, entries);
  if (early !== undefined) return early;
  const files = entries.map((entry) => entry.slice(3));
  // Без фильтра git записал бы в коммит не то, что должен (LFS — данные вместо указателей).
  const converted = await filtered(git, [...files, ...forced], [undefined]);
  if (converted.length > 0) return { outcome: "merge_filter_required" as const, files: converted };
  await stageKept(git, entries, removed, forced);
  const late = await unfitInIndex(git, base, removed);
  // Индекс — как на вершине: работа остаётся в файлах копии, ничего не теряется.
  if (late !== undefined && (files.length > 0 || forced.length > 0) && (await git(["reset", "--quiet"])).code !== 0) refuse("git_failed");
  return late;
}

async function stageKept(git: Git, entries: readonly string[], removed: ReadonlySet<string>, forced: readonly string[]): Promise<void> {
  if (removed.size === 0) {
    if (entries.length > 0 && (await git(["add", "-A"])).code !== 0) refuse("git_failed");
  } else {
    // Уже проиндексированное остаётся в индексе. Снятое из него возвращаем к HEAD до коммита обычной работы.
    await addPaths(git, "-A", entries.filter((entry) => entry[1] !== " ").map((entry) => entry.slice(3)));
    await chunked([...removed], async (chunk) => ((await git(["reset", "--quiet", "--", ...chunk])).code === 0 ? [] : refuse("git_failed")));
  }
  await addPaths(git, "-f", forced);
}

/** Столько не вошедших путей называется поимённо. */
const SKIPPED_SHOWN = 20;

interface Missed {
  /** Всё, что осталось вне ветки и что проект не игнорирует. */
  readonly all: readonly string[];
  /** Из этого — без чего карточка пуста. */
  readonly substantial: readonly string[];
}

async function missedIn(plain: Git, excludes: CardExcludes): Promise<Missed> {
  const excluded = [...excludes.directories, ...(await junkFiles((args) => listed(plain, args), excludes.directories))];
  const all = excluded.length === 0 ? [] : (await chunked(excluded, (chunk) => listed(plain, [...UNIGNORED, ...chunk]))).sort();
  const substantial = new Set(excludes.substantial);
  return { all, substantial: all.filter((path) => substantial.has(path)) };
}

/** Служебное проверяющему не называется: его не берут по правилу, а не по недосмотру автора. */
const named = ({ all }: Missed) => {
  const shown = all.filter((path) => servicePlace(path, []) === null);
  return shown.length === 0 ? {} : { skipped: { paths: shown.slice(0, SKIPPED_SHOWN), count: shown.length } };
};

/** Коммитить нечего: пусто ли в самом деле, или всё сделанное осталось в исключённых каталогах. */
function nothing(missed: Missed, at: string, base: string) {
  // Карточка, у которой есть свои коммиты, уже что-то несёт.
  if (missed.substantial.length > 0 && base === at) {
    return { ok: true as const, outcome: "excluded_only" as const, files: bounded([...missed.substantial]), head: at };
  }
  return { ok: true as const, outcome: "clean" as const, head: at, ...named(missed) };
}

/** Коммит индекса в копии; текст даёт код. */
async function committed(place: Place, git: Git, copy: Copy, message: string, author: Identity): Promise<string> {
  if ((await git(["commit", "--quiet", "--no-verify", "--no-gpg-sign", "--no-status", "-m", message], { author })).code !== 0) refuse("git_failed");
  return (await resolved(place.sure.card(copy), "HEAD")) ?? refuse("git_failed");
}

/**
 * Служебное, которое автор закоммитил сам, снимается с вершины отдельным коммитом: история автора и остальная работа целы,
 * а в разнице с веткой заявки этих файлов нет.
 */
async function unload(place: Place, git: Git, copy: Copy, files: readonly string[], head: string): Promise<string> {
  if (files.length === 0) return head;
  await chunked(files, async (chunk) => ((await git(["rm", "--cached", "--quiet", "--", ...chunk])).code === 0 ? [] : refuse("git_failed")));
  return committed(place, git, copy, "Империум: служебные папки машины сняты", IDENTITY);
}

async function carriedAt(git: Git, before: string, removed: ReadonlySet<string>): Promise<string[]> {
  const existing = await pathsInTree(git, before, [...removed]);
  return [...removed].filter((path) => existing.has(path));
}

export async function commitWork(place: Place, path: string, message: string, author: Identity, scratch: string, keep: readonly string[], since?: string) {
  const copy = await copyAt(place, path);
  const plain = place.git.card(copy);
  const excludes = await cardExcludes((args) => listed(plain, args), copy.directory, scratch);
  const git = place.git.card(copy, excludes.file);
  const before = (await resolved(git, "HEAD")) ?? refuse("git_failed");
  const at = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (at.stdout.trim() === `refs/heads/${place.branch}`) refuse("branch_in_use");
  if (await underway(copy)) return { ok: true as const, outcome: "busy" as const, head: before };
  const shared = await sharedWithRequest(place, git, before);
  const base = await cardOrigin(git, before, shared, since);
  const entries = await listed(git, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--no-renames"]);
  const untracked = entries.filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(3));
  const visible = new Set(untracked);
  const forced = (await namedUntracked(git, keep)).filter((file) => !visible.has(file));
  const tracked = await changedNames(git, base);
  const removed = await removedServiceFiles(git, { base, shared, head: before }, { tracked, untracked, keep }, scratch);
  const carried = await carriedAt(git, before, removed);
  const stop = await stage(git, copy, entries.filter((entry) => !removed.has(entry.slice(3))), base, removed, forced);
  if (stop !== undefined) return { ok: true as const, outcome: stop.outcome, files: bounded(stop.files), head: before };
  const missed = await missedIn(plain, excludes);
  // Работы в индексе может не быть и при изменённой копии: всё изменённое оказалось служебным.
  const staged = (await changes(git, ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", before])).length > 0;
  const made = staged ? await committed(place, git, copy, message, author) : before;
  const head = await unload(place, git, copy, carried, made);
  const stripped = removed.size === 0 ? {} : { stripped: [...removed].sort() };
  if (head !== before) return { ok: true as const, outcome: "committed" as const, head, ...named(missed), ...stripped };
  return { ...nothing(missed, before, base), ...stripped };
}

/** Что копия несёт сверх коммита `since`: зафиксированное, изменённое и новое; игнорируемое и мусор установки не в счёт. */
export async function copyChanges(place: Place, path: string, since: string, context: QualityToolContext, submittedHead?: string) {
  const copy = await copyAt(place, path);
  const plain = place.git.card(copy);
  const scratch = context.experimental_paths.tempDir ?? context.experimental_paths.dataDir;
  const excludes = await cardExcludes((args) => listed(plain, args), copy.directory, scratch);
  const git = place.git.card(copy, excludes.file);
  if ((await resolved(git, since)) === null) refuse("source_missing");
  const head = (await resolved(git, "HEAD")) ?? refuse("git_failed");
  if (submittedHead !== undefined && head !== submittedHead) refuse("branch_moved");
  const shared = await sharedWithRequest(place, git, head);
  const untracked = submittedHead === undefined ? await listed(git, ["ls-files", "-z", "--others", "--exclude-standard"]) : [];
  const tracked = await changedNames(git, since, submittedHead);
  const own = submittedHead === undefined ? tracked : await beyondRequest(place, git, since, submittedHead, tracked);
  const removed = await removedServiceFiles(git, { base: since, shared, head }, { tracked, untracked, keep: [] }, scratch);
  const changed = await changedSince(git, since, own.filter(({ path }) => !removed.has(path)), untracked.filter((path) => !removed.has(path)), submittedHead);
  const checked = await checkedChanges(git, since, changed, [place.repository, copy.directory], context, submittedHead);
  return { ok: true as const, changes: checked };
}

/** Имена для графа. Содержимое тестов и временный файл исключений здесь не нужны. */
export async function readCopyChangedPaths(place: Place, path: string, since: string) {
  const git = place.git.card(await copyAt(place, path));
  if ((await resolved(git, since)) === null) return refuse("source_missing");
  const { paths } = await graphFileChanges(git, since);
  return { ok: true as const, paths };
}

async function graphFileChanges(git: Git, since: string, head?: string) {
  const tracked = await changedNames(git, since, head);
  const untracked = head === undefined ? await listed(git, ["ls-files", "-z", "--others", "--exclude-standard"]) : [];
  const paths = [...new Set([...tracked.map(change => change.path), ...untracked])].sort();
  if (paths.length > 20_000) return refuse("git_output_too_large");
  const added = [...new Set([...tracked.filter(change => change.status === "A").map(change => change.path), ...untracked])].sort();
  return { paths, added };
}

/** Первая запись собственного HEAD создаётся вместе с рабочей копией, до действий автора. */
async function copyBirth(git: Git): Promise<string> {
  const log = await git(["reflog", "show", "--format=%H%x00%gs", "HEAD"]);
  const [base, action] = log.stdout.trimEnd().split("\n").at(-1)?.split("\0") ?? [];
  return log.code === 0 && action === "" && base && SHA.test(base) ? base : refuse("source_missing");
}

export async function schemeGraphBasis(place: Place, input: { path: string; head?: string } | { base: string; head: string }) {
  const git = "path" in input ? place.git.card(await copyAt(place, input.path)) : place.git.repository;
  const base = "base" in input ? input.base : await copyBirth(git);
  const candidate = input.head ?? await resolved(git, "HEAD");
  if (!candidate || (await git(["merge-base", "--is-ancestor", base, candidate])).code !== 0) return refuse("source_missing");
  const inherited = "path" in input ? await inheritedTip(place, git, base, candidate) : {};
  const diff = await graphFileChanges(git, base, input.head);
  const added = inherited.inherited === undefined ? diff.added : (await graphFileChanges(git, inherited.inherited, input.head)).added;
  return { ok: true as const, base, paths: diff.paths, added, ...inherited };
}

async function inheritedTip(place: Place, git: Git, base: string, candidate: string) {
  const tip = await resolved(place.git.repository, `refs/heads/${place.branch}`);
  if (tip === null) return refuse("branch_missing");
  const found = await git(["merge-base", tip, candidate]);
  const inherited = found.stdout.trim();
  if (found.code !== 0 || !SHA.test(inherited)) return refuse("source_missing");
  if (inherited === base || (await git(["merge-base", "--is-ancestor", base, inherited])).code !== 0) return {};
  return { inherited };
}

type Tracked = Awaited<ReturnType<typeof changedNames>>;

async function beyondRequest(place: Place, git: Git, since: string, head: string, changes: Tracked): Promise<Tracked> {
  if (changes.length === 0) return changes;
  const request = await resolved(place.git.repository, `refs/heads/${place.branch}`);
  if (request === null) return changes;
  const different = new Set((await changedNames(git, request, head)).map(({ path }) => path));
  const deleted = changes.filter(({ path, status }) => status === "D" && !different.has(path)).map(({ path }) => path);
  const inherited = await sharedDeletions(git, since, request, deleted);
  return changes.filter(({ path, status }) => different.has(path) || (status === "D" && !inherited.has(path)));
}

/** Удаление наследуется лишь для файла из общей истории. Уникальный тест карточки ветка заявки удалить не могла. */
async function sharedDeletions(git: Git, since: string, request: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
  if (paths.length === 0) return new Set();
  const { code, stdout } = await git(["merge-base", since, request]);
  return code === 0 ? pathsInTree(git, stdout.trim(), paths) : new Set();
}

const COMPARED = ["-z", "--no-renames", "--no-ext-diff", "--no-textconv"] as const;
/** Виды изменения — те же, что в порту (`CopyChange`): host-часть правил проекта не тянет. */
type ChangeKind = "new" | "extended" | "reduced" | "deleted";
type FileChange = { path: string; kind: ChangeKind; line?: number };
const TEST_READ_MS = 30_000;

async function checkedChanges(
  git: Git, since: string, changes: FileChange[], roots: readonly string[], context: QualityToolContext, head?: string,
): Promise<FileChange[]> {
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(TEST_READ_MS)]);
  for (const change of changes) {
    if (change.kind !== "extended") continue;
    const line = await testDisabled(git, since, change.path, roots, { ...context, signal }, head);
    if (line === undefined) continue;
    change.kind = "reduced";
    change.line = line;
  }
  return changes;
}

/** Перечень целиком, без обрезки: по нему решают, что станет вершиной карточки. */
async function changedSince(
  git: Git, since: string, tracked: Tracked, untracked: readonly string[], head?: string,
): Promise<{ path: string; kind: ChangeKind }[]> {
  // Разница одного перевода строки в конце файла — не правка: дописать тест без неё нельзя.
  const modified = tracked.filter(({ status }) => status === "M").map(({ path }) => path);
  const revisions = head === undefined ? [since] : [since, head];
  const counts = await chunked(modified, (chunk) => listed(git, ["diff", "--numstat", ...COMPARED, "--ignore-space-at-eol", ...revisions, "--", ...chunk]));
  const shrunk = new Set(counts.flatMap((line) => {
    const [, removed, ...path] = line.split("\t");
    return removed === "0" ? [] : [path.join("\t")];
  }));
  const kinds = new Map<string, ChangeKind>(untracked.map((path) => [path, "new"]));
  for (const { status, path } of tracked) kinds.set(path, kindOf(status, shrunk.has(path)));
  return [...kinds.keys()].sort().map((path) => ({ path, kind: kinds.get(path)! }));
}

function kindOf(state: string, shrunk: boolean): ChangeKind {
  if (state === "A") return "new";
  if (state === "D") return "deleted";
  // Смена типа файла и неслитое — не «дописали».
  return state === "M" && !shrunk ? "extended" : "reduced";
}

/** Чистая связанная копия должна входить в сдачу; тестировщик мог добавить поверх неё свои тесты. */
export async function assertSpecialistCopy(place: Place, path: string, submitted: string): Promise<void> {
  const copy = await copyAt(place, path);
  const git = place.git.card(copy);
  if (await underway(copy)) return refuse("git_busy");
  const head = await resolved(git, "HEAD");
  if (head === null || (await git(["merge-base", "--is-ancestor", head, submitted])).code !== 0) return refuse("branch_moved");
  const entries = await listed(git, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--no-renames"]);
  if (entries.length > 0) refuse("copy_head_changed");
}
