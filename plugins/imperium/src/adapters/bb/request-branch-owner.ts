// К3 (T1575): «влить итог» — локальное слияние ветки заявки в ветку по умолчанию в рабочей копии владельца, без push.
// Всё, что может пойти не так, проверяется чтениями до первой записи: сомневаемся — отказываем. Если запись всё же не
// удалась, убирается только сделанное этим слиянием.
import { access, constants, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDirectory, misspelled, occupied, onDisk, respell, same, spellings, unicodeCollision, unicodeRenames } from "./request-branch-disk.ts";
import {
  bounded, chunked, changes, filtered, IN_PROGRESS, listed, refuse, resolved, setting, SHA, statusPaths, worktrees, written, type Change, type Git, type Identity, type Place,
} from "./request-branch-git.ts";

/** Хуки, которые git запускает при `merge --no-ff`. Здесь они не запускаются — окно говорит об этом владельцу. */
const MERGE_HOOKS = ["pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-merge", "reference-transaction"];
const GITLINK = "160000";
const SYMLINK = "120000";

const message = (place: Place) => `Империум: слияние ${place.branch}`;

/** Копия владельца стоит не на ветке по умолчанию, та выписана ещё где-то или в копии идёт другая операция git. */
async function busy(place: Place, git: Git, into: string): Promise<boolean> {
  for (const name of IN_PROGRESS) if (await occupied(join(place.repository, ".git", name))) return true;
  const { code, stdout } = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (code !== 0 || stdout.trim() !== `refs/heads/${into}`) return true;
  // Вторая копия той же ветки после слияния осталась бы на старых файлах.
  return (await worktrees(git)).filter((copy) => copy.branch === `refs/heads/${into}`).length > 1;
}

/** Отслеживаемые файлы с изменениями в рабочей копии или в индексе. */
const modified = async (git: Git): Promise<string[]> =>
  statusPaths(await listed(git, ["status", "--porcelain", "-z", "--untracked-files=no", "--ignore-submodules=dirty"]));

/** Помеченные `assume-unchanged` и `skip-worktree`: их правки `status` не показывает. */
async function hidden(git: Git, paths: readonly string[]): Promise<string[]> {
  const entries = await chunked(paths, (chunk) => listed(git, ["ls-files", "-v", "-z", "--", ...chunk]));
  return entries.filter((entry) => /^(?:[a-z]|S) /.test(entry)).map((entry) => entry.slice(2));
}

/**
 * Неотслеживаемое и игнорируемое на путях, которые слияние добавляет: игнорируемое git перезаписал бы молча, а во вложенный
 * репозиторий дописал бы. Остальные неотслеживаемые слиянию не мешают.
 */
async function overwritten(place: Place, git: Git, added: readonly string[]): Promise<string[]> {
  if (added.length === 0) return [];
  // Без правил игнорирования список называет все неотслеживаемые, каталог — одной записью.
  const untracked = await listed(git, ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"]);
  const found = new Set<string>();
  for (const path of added) {
    const name = same(path);
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const parent = parts.slice(0, depth).join("/");
      if (await occupied(join(place.repository, parent, ".git"))) found.add(`${parent}/`);
    }
    for (const entry of untracked) {
      const taken = same(entry);
      const directory = taken.endsWith("/");
      // Неотслеживаемое стоит на самом пути, под ним или файлом на месте каталога.
      if (taken === name || taken.startsWith(`${name}/`) || (!directory && name.startsWith(`${taken}/`))) found.add(entry);
      // Каталог в списке свёрнут: занят ли путь внутри него, говорит только диск.
      else if (directory && name.startsWith(taken) && (await occupied(join(place.repository, path)))) found.add(path);
    }
  }
  return [...found];
}

async function hasMergeHooks(place: Place): Promise<boolean> {
  const configured = await setting(place, ["config", "-z", "--type=path", "--get", "core.hooksPath"]);
  const directory = resolve(place.repository, configured ?? join(".git", "hooks"));
  for (const name of MERGE_HOOKS) {
    if (await access(join(directory, name), constants.X_OK).then(() => true, () => false)) return true;
  }
  return false;
}

/** Ветка заявки уже в ветке по умолчанию. Автор и хуки называются, только если влил сам плагин. */
async function alreadyMerged(place: Place, git: Git, work: string, at: string) {
  const fields = await listed(git, ["log", "--merges", "--first-parent", "--no-show-signature", "-z", "--format=%P%x00%an%x00%s", `${work}..${at}`]);
  let author = "";
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i]?.split(" ")[1] === work && fields[i + 2] === message(place)) author = fields[i + 1] as string;
  }
  return { ok: true as const, outcome: "already" as const, head: at, author, hooksSkipped: author !== "" && (await hasMergeHooks(place)) };
}

const contains = async (git: Git, commit: string, at: string): Promise<boolean> => (await git(["merge-base", "--is-ancestor", commit, at])).code === 0;

/** Влит ли названный коммит в ветку по умолчанию: ничего не пишет. */
export async function mergedInto(place: Place, into: string, commit: string) {
  const git = place.git.owner;
  const target = (await resolved(git, `refs/heads/${into}`)) ?? refuse("base_missing");
  const ancestry = await git(["merge-base", "--is-ancestor", commit, target]);
  if (ancestry.code === 1) {
    // Пока слияние или запись индекса не завершены, отсутствие коммита ещё может измениться.
    for (const path of ["MERGE_HEAD", "index.lock"]) {
      if (await occupied(join(place.repository, ".git", path))) refuse("git_busy");
    }
    return { ok: true as const, merged: false, author: "", hooksSkipped: false };
  }
  if (ancestry.code !== 0) return refuse("source_missing");
  const { author, hooksSkipped } = await alreadyMerged(place, git, commit, target);
  return { ok: true as const, merged: true, author, hooksSkipped };
}

const busyAt = (head: string) => ({ ok: true as const, outcome: "busy" as const, head });
const held = (outcome: "dirty" | "conflict" | "merge_filter_required" | "incomplete", files: readonly string[], head: string) =>
  ({ ok: true as const, outcome, files: bounded(files), head });

// ── Возврат после сбоя записи. ──

/** Что лежало по путям слияния до него и как было названо: к этому и возвращают. */
interface Before {
  readonly state: ReadonlyMap<string, string>;
  readonly names: readonly string[];
}

/** До слияния по пути лежал файл: добавляемый «новый» путь этого диска может оказаться прежним файлом другого написания. */
const heldFile = (state: string | undefined): boolean => state !== "absent" && state !== "other";
const writable = (list: readonly Change[]): Change[] => list.filter((change) => change.oldMode !== GITLINK && change.newMode !== GITLINK);

/** Добавляемый путь занят отслеживаемым файлом, который слияние не убирает: записало бы поверх него. */
function twins(list: readonly Change[], added: readonly string[], before: Before): string[] {
  const removed = new Set(list.filter((change) => change.status === "D").map((change) => same(change.path)));
  return added.filter((path) => heldFile(before.state.get(path)) && !removed.has(same(path)));
}

/** Каталоги добавляемых путей, которых ещё нет (в том числе на месте файла): после неудачи убираются только они. */
async function missing(place: Place, added: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const path of added) {
    for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) if (!(await isDirectory(join(place.repository, parent)))) found.add(parent);
  }
  return [...found];
}

/** Пути слияния, на которых лежит не то, что было до него, и имена, записанные теперь иначе. */
async function differing(place: Place, git: Git, list: readonly Change[], before: Before): Promise<string[]> {
  const state = await onDisk(place.repository, git, writable(list));
  const changed = writable(list).filter((change) => state.get(change.path) !== before.state.get(change.path)).map((change) => change.path);
  return [...changed, ...(await misspelled(place.repository, before.names))];
}

/** Убирает добавленное слиянием и возвращает изменённое и удалённое им; чужое содержимое не трогает. Ответ — что не вышло. */
async function restore(place: Place, git: Git, list: readonly Change[], before: Before, created: readonly string[]): Promise<string[]> {
  const files = writable(list);
  const written = await onDisk(place.repository, git, files);
  // Наше — то, что записало бы это слияние. Где до него лежал файл, там ничего не удаляется: его вернёт запись из HEAD.
  for (const change of files) {
    if (change.status !== "A" || heldFile(before.state.get(change.path)) || written.get(change.path) !== change.newId) continue;
    await rm(join(place.repository, change.path), { force: true }).catch(() => undefined);
  }
  for (const directory of [...created].sort((a, b) => b.length - a.length)) await rmdir(join(place.repository, directory)).catch(() => undefined);
  // Два пути, различающиеся только написанием, на таком диске — один файл: записанное по любому из них тоже наше.
  const ours = new Set(files.map((change) => `${same(change.path)} ${change.newId}`));
  const now = await onDisk(place.repository, git, files);
  const back = files.filter((change) => {
    const state = now.get(change.path);
    if (change.status === "A" || state === before.state.get(change.path)) return false;
    return state === "absent" || ours.has(`${same(change.path)} ${state}`);
  }).map((change) => change.path);
  await chunked(back, async (chunk) => {
    await git(["checkout-index", "-f", "--", ...chunk]);
    return [];
  });
  await respell(place.repository, before.names);
  const left = await differing(place, git, list, before);
  const indexed = new Set(await modified(git));
  return [...new Set([...left, ...files.filter((change) => change.status !== "A" && indexed.has(change.path)).map((change) => change.path)])];
}

async function recover(
  started: Place, into: string, work: string, target: string, list: readonly Change[], before: Before, created: readonly string[],
) {
  const place: Place = { ...started, git: started.sure };
  const git = place.git.owner;
  const merging = await resolved(git, "MERGE_HEAD");
  let clashes: string[] = [];
  if (merging !== null) {
    // Своё слияние узнаётся по сообщению: начатое владельцем не отменяется и ничего в нём не трогается.
    const note = await readFile(join(place.repository, ".git", "MERGE_MSG"), "utf8").catch(() => "");
    if (note.split("\n")[0] !== message(place)) return busyAt((await resolved(git, "HEAD")) ?? target);
    clashes = await listed(git, ["diff", "--name-only", "--no-ext-diff", "--no-textconv", "--diff-filter=U", "-z"]);
    await git(["merge", "--abort"]);
  }
  const now = (await resolved(git, "HEAD")) ?? refuse("git_failed");
  if ((await resolved(git, "MERGE_HEAD")) !== null) return held("incomplete", list.map((change) => change.path), now);
  if ((await git(["merge-base", "--is-ancestor", work, now])).code === 0) return alreadyMerged(place, git, work, now);
  if (await busy(place, git, into)) return busyAt(now);
  // Чужой коммит во время слияния: прежнее состояние вернула отмена, а перечень путей относится к старой вершине.
  if (now === target) {
    const left = await restore(place, git, list, before, created);
    if (left.length > 0) return held("incomplete", left, now);
  }
  return clashes.length > 0 ? held("conflict", clashes, now) : refuse("merge_failed");
}

/** git умер, не дойдя до конца: его замок мог остаться, поэтому ничего не трогается — называется только изменённое. */
async function broken(started: Place, work: string, target: string, list: readonly Change[], before: Before, error: unknown) {
  const place: Place = { ...started, git: started.sure };
  const git = place.git.owner;
  const now = (await resolved(git, "HEAD")) ?? target;
  if ((await git(["merge-base", "--is-ancestor", work, now])).code === 0) return alreadyMerged(place, git, work, now);
  const left = await differing(place, git, list, before);
  if (left.length === 0) throw error;
  return held("incomplete", left, now);
}

/** Что вливать и куда: названный коммит, пока он вершина ветки, либо вершина. `answer` — вливать нечего. */
async function subject(place: Place, git: Git, into: string, shown: string | undefined) {
  const tip = await resolved(git, `refs/heads/${place.branch}`);
  const work = shown ?? tip ?? refuse("branch_missing");
  const target = (await resolved(git, `refs/heads/${into}`)) ?? refuse("base_missing");
  // Раньше прочих проверок: повтор после перезапуска отвечает «уже влито», что бы ни делал с копией и веткой владелец потом.
  if (await contains(git, work, target)) return { over: true as const, answer: await alreadyMerged(place, git, work, target) };
  if (tip === null) refuse("branch_missing");
  return tip === work ? { over: false as const, work, target } : { over: true as const, answer: { ok: true as const, outcome: "moved" as const, head: tip } };
}

const difference = (git: Git, from: string, to: string) =>
  changes(git, ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-commit-id", from, to]);

/** Сохраняет написание из ветки владельца, содержимое из пробного дерева и обоих родителей слияния. */
async function normalizedTree(git: Git, scratch: string, tree: string, renames: ReturnType<typeof unicodeRenames>): Promise<string> {
  const dir = await mkdtemp(join(scratch, "imperium-unicode-"));
  const options = { index: join(dir, "index") };
  try {
    if ((await git(["read-tree", tree], options)).code !== 0) refuse("merge_failed");
    for (const { path, oldPath, newMode, newId } of renames) {
      if ((await git(["update-index", "--force-remove", "--", path], options)).code !== 0) refuse("merge_failed");
      if ((await git(["update-index", "--add", "--cacheinfo", `${newMode},${newId},${oldPath}`], options)).code !== 0) refuse("merge_failed");
    }
    return await written(git(["write-tree"], options));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function finish(place: Place, into: string, author: Identity, scratch: string, assertWindow: () => void, shown?: string) {
  assertWindow();
  const git = place.git.owner;
  const from = await subject(place, git, into, shown);
  if (from.over) return from.answer;
  const { work, target } = from;
  if (await busy(place, git, into)) return busyAt(target);
  const tracked = await modified(git);
  // Пробное слияние пишет только объекты: при конфликте копия владельца не меняется даже на время.
  const trial = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", target, work]);
  const [tree = "", ...clashes] = trial.stdout.split("\0").filter((part) => part !== "");
  if (trial.code === 1 && clashes.length > 0) return tracked.length > 0 ? held("dirty", tracked, target) : held("conflict", clashes, target);
  if (trial.code !== 0 || !SHA.test(tree)) refuse("git_failed");
  const raw = await difference(git, target, tree);
  const collision = await unicodeCollision(place.git.repository, tree, raw);
  if (collision.length > 0) return held("conflict", collision, target);
  const renames = unicodeRenames(raw);
  const safeTree = renames.length === 0 ? tree : await normalizedTree(place.git.repository, scratch, tree, renames);
  const list = safeTree === tree ? raw : await difference(git, target, safeTree);
  const paths = list.map((change) => change.path);
  const converted = await filtered(git, [...new Set([...paths, ...tracked])], [undefined, safeTree]);
  if (converted.length > 0) return held("merge_filter_required", converted, target);
  const added = list.filter((change) => change.status === "A").map((change) => change.path);
  const before: Before = { state: await onDisk(place.repository, git, writable(list)), names: await spellings(place.repository, paths) };
  const blocking = [...tracked, ...(await hidden(git, paths)), ...(await overwritten(place, git, added)), ...twins(list, added, before)];
  if (blocking.length > 0) return held("dirty", blocking, target);

  const hooksSkipped = await hasMergeHooks(place);
  const created = await missing(place, added);
  assertWindow();
  const command = safeTree === tree ? ["merge", "--no-ff", "--quiet", "--no-stat", "--no-edit", "-m", message(place), work]
    : ["merge", "--ff-only", "--quiet", "--no-stat", await written(place.git.repository(["commit-tree", safeTree, "-p", target, "-p", work, "-m", message(place)], { author }))];
  assertWindow();
  let code: number;
  try {
    ({ code } = await git(command, { author }));
  } catch (error) {
    return broken(place, work, target, list, before, error);
  }
  if (code !== 0) return recover(place, into, work, target, list, before, created);
  const head = (await resolved(place.sure.owner, "HEAD")) ?? refuse("git_failed");
  return { ok: true as const, outcome: "merged" as const, head, author: author.name, hooksSkipped };
}
