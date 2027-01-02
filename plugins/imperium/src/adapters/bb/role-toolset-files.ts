import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { replaceToolsetSettings, settingsObject, type AppliedToolsetFiles } from "./role-toolset-settings.ts";

type Link = { name: string; path: string };

export const isSkillLinkName = (name: string): boolean => /^[\w][\w.-]*$/u.test(name);

async function exists(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function folder(path: string) {
  await mkdir(path).catch(error => { if (error.code !== "EEXIST") throw error; });
  if (!(await lstat(path)).isDirectory()) throw Error("toolset_path_conflict");
}

export async function toolsetText(path: string, limit = 1024 * 1024): Promise<string | undefined> {
  const stat = await exists(path);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > limit) throw Error("toolset_path_conflict");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return await file.readFile("utf8"); }
  finally { await file.close(); }
}

const excludeQueue = new Map<string, Promise<void>>();
async function appendExclusions(exclude: string, rules: readonly string[], skills: readonly string[]) {
  const before = excludeQueue.get(exclude) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(async () => {
    await folder(dirname(exclude));
    const previous = await exists(exclude);
    const text = await toolsetText(exclude) ?? "";
    const eol = text.match(/\r?\n/u)?.[0] ?? "\n";
    const lines = [...text.matchAll(/([^\n]*?)(\r?\n|$)/gu)].filter(match => match[0] !== "")
      .map(match => ({ value: match[1]!, ending: match[2]! }));
    const append = (...added: string[]) => {
      const last = lines.at(-1);
      if (last && !last.ending) last.ending = eol;
      lines.push(...added.map(value => ({ value, ending: eol })));
    };
    for (const rule of rules) if (!lines.some(line => line.value === rule)) append("# Imperium toolset", rule);
    for (const skill of skills) {
      const pattern = "/.claude/skills/" + skill;
      const allowDirectory = "!" + pattern + "/";
      const at = lines.findIndex((line, index) => line.value === pattern && lines[index - 1]?.value === "# Imperium toolset");
      if (at < 0) append("# Imperium toolset", pattern, allowDirectory);
      else if (lines[at + 1]?.value !== allowDirectory) {
        const line = lines[at]!;
        if (!line.ending) line.ending = eol;
        lines.splice(at + 1, 0, { value: allowDirectory, ending: line.ending });
      }
    }
    const next = lines.map(line => line.value + line.ending).join("");
    if (next === text) return;
    const temp = exclude + ".imperium-" + randomUUID();
    await writeFile(temp, next, { flag: "wx", mode: 0o600 });
    try {
      if (previous) await chmod(temp, previous.mode & 0o7777);
      await rename(temp, exclude);
    }
    finally { await unlink(temp).catch(() => undefined); }
  });
  excludeQueue.set(exclude, next);
  try { await next; }
  finally { if (excludeQueue.get(exclude) === next) excludeQueue.delete(exclude); }
}

export async function writeToolsetFiles(worktree: string, exclude: string, settings: object, links: readonly Link[], ignored?: (paths: readonly string[]) => Promise<boolean>,
  previous?: AppliedToolsetFiles, wanted?: readonly string[], remember?: (applied: AppliedToolsetFiles) => Promise<void>) {
  const claude = join(worktree, ".claude"), skills = join(claude, "skills");
  await folder(claude);
  if (links.length) await folder(skills);
  const external: Link[] = [];
  for (const { name, path } of links) {
    if (!isSkillLinkName(name) || !isAbsolute(path)) throw Error("toolset_path_conflict");
    const at = join(skills, name);
    const existing = await exists(at);
    if (existing?.isDirectory() && await realpath(at) === await realpath(path)) continue;
    if (existing && (!existing.isSymbolicLink() || await readlink(at) !== path)) throw Error("toolset_path_conflict");
    external.push({ name, path });
  }
  const file = join(claude, "settings.local.json");
  const old = await toolsetText(file);
  const next = replaceToolsetSettings(settingsObject(JSON.parse(old ?? "{}")), settings, previous, wanted);
  const text = JSON.stringify(next.settings, null, 2) + "\n";
  const ownSettings = old === undefined || digest(old) === previous?.settingsHash;
  await appendExclusions(exclude, ["/.claude/settings.local.json", "/.claude/settings.local.json.imperium-*",
    ], external.map(({ name }) => name));
  const temp = file + ".imperium-" + randomUUID();
  if (ignored && !await ignored([".claude/settings.local.json", ".claude/" + temp.slice(dirname(temp).length + 1),
    ...external.map(({ name }) => ".claude/skills/" + name)])) throw Error("toolset_not_ignored");
  const owned: Link[] = [];
  for (const link of external) {
    if (!await exists(join(skills, link.name)) || previous?.links.some(one => one.name === link.name && one.path === link.path)) owned.push(link);
  }
  const applied = { ...next.applied, links: owned, ...(ownSettings ? { settingsHash: digest(text) } : {}) };
  // До первой записи: оборванный пуск оставит и файлы, и доказательство, что они наши.
  await remember?.(applied);
  for (const link of previous?.links ?? []) {
    if (!isSkillLinkName(link.name) || external.some(one => one.name === link.name)) continue;
    if (await ownLink(skills, link)) await unlink(join(skills, link.name));
  }
  for (const { name, path } of external) {
    const at = join(skills, name);
    if (!await exists(at)) await symlink(path, at, "dir");
  }
  await writeFile(temp, text, { flag: "wx", mode: 0o600 });
  try { await rename(temp, file); }
  finally { await unlink(temp).catch(() => undefined); }
  return { applied, missing: next.missing };
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

async function ownLink(skills: string, link: Link): Promise<boolean> {
  const at = join(skills, link.name);
  return Boolean((await exists(at))?.isSymbolicLink() && await readlink(at) === link.path);
}

export async function ownedToolsetPaths(cwd: string, applied?: AppliedToolsetFiles): Promise<string[]> {
  if (!applied) return [];
  const claude = join(cwd, ".claude"), skills = join(claude, "skills");
  if (!(await exists(claude))?.isDirectory()) return [];
  const paths: string[] = [];
  const hash = applied.settingsHash;
  if (hash) {
    const text = await toolsetText(join(claude, "settings.local.json"));
    if (text !== undefined && digest(text) === hash) paths.push(".claude/settings.local.json");
    for (const name of await readdir(claude)) {
      if (!name.startsWith("settings.local.json.imperium-")) continue;
      const left = await toolsetText(join(claude, name));
      if (left !== undefined && digest(left) === hash) paths.push(".claude/" + name);
    }
  }
  if (!(await exists(skills))?.isDirectory()) return paths;
  for (const link of applied.links) if (isSkillLinkName(link.name) && await ownLink(skills, link)) paths.push(".claude/skills/" + link.name);
  return paths;
}
