import { tagName, type GitAction, type GitResult } from "../../core/git.ts";
import type { GitRun } from "./git-process.ts";
import { commitOf } from "./reset-git.ts";

export type TagAction = Extract<GitAction, {kind: "tags" | "tagPreview" | "tagCreate" | "tagDelete" | "tagPush"}>;
/** What the tag work needs of the worktree: its Git, its root, a status read, and the local origin a push may reach. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>; origin(): Promise<string>};
type Row = NonNullable<GitResult["tags"]>["entries"][number];

const fail = (code: string): never => { throw new Error(code); };
const PAGE = 100;
const READ = 500;
// Control, format (direction controls among them) and line-separator characters of a message are not shown as they are.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const cut = (text: string, max: number) => { const chars = [...text]; return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text; };

/** The name as a ref of its own: the pattern first, then Git's own rules (`..`, `.lock`, `@{`, a trailing slash). */
async function checked(git: GitRun, name: string) {
  if (!tagName.safeParse(name).success) return fail("INVALID_TAG");
  if ((await git(["check-ref-format", "refs/tags/" + name], {codes: [0, 1, 128]})).code !== 0) return fail("INVALID_TAG");
  return name;
}

/** The value of a tag's ref (its own object for an annotated one), or "" when there is no such tag. */
async function objectOf(git: GitRun, name: string) {
  return (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", "refs/tags/" + name], {codes: [0, 1]})).text.trim();
}

const format = ["%(refname:strip=2)", "%(objecttype)", "%(objectname)", "%(*objecttype)", "%(*objectname)", "%(taggername)", "%(taggerdate:iso-strict)", "%(contents:subject)"].join("%1f") + "%00";

async function list(git: GitRun, offset: number): Promise<NonNullable<GitResult["tags"]>> {
  const {text} = await git(["for-each-ref", "--sort=-creatordate", "--count=" + (READ + 1), "--format=" + format, "refs/tags"], {limit: 4 * 1024 * 1024, truncate: true});
  const rows: Row[] = [];
  for (const record of text.split("\0")) {
    if (!record.trim()) continue;
    const [name, type, object, innerType, inner, tagger, date, subject] = record.replace(/^\n/, "").split("\u001f");
    if (!name || !object) continue;
    const annotated = type === "tag";
    rows.push({
      name, type: annotated ? "annotated" : "lightweight", object: object as Row["object"],
      target: (annotated ? (innerType === "commit" ? inner : null) : type === "commit" ? object : null) as Row["target"] ?? null,
      tagger: annotated && tagger ? cut(tagger.replace(HIDDEN, " "), 250) : null, date: annotated && date ? date : null,
      message: annotated ? cut((subject ?? "").replace(HIDDEN, " ").replace(/\s+/g, " ").trim(), 200) : "",
    });
  }
  const shown = rows.slice(0, READ);
  return {entries: shown.slice(offset, offset + PAGE), more: offset + PAGE < shown.length, ...(rows.length > READ ? {truncated: true} : {})};
}

/**
 * Pushes one tag, never forced. A tag the server already has under that name must be this very object: the same is "already
 * there" and needs no push, another one is refused (TAG_DIFFERS) and left alone.
 */
export async function pushTag(git: GitRun, origin: string, name: string, expected: string): Promise<"TAG_PUSHED" | "TAG_PRESENT"> {
  await checked(git, name);
  const current = await objectOf(git, name);
  if (!current) return fail("NOT_FOUND");
  if (current !== expected) return fail("STALE_TAG");
  const ref = "refs/tags/" + name;
  const {text} = await git(["ls-remote", "--tags", "--", origin, ref], {timeout: 60_000});
  const there = text.split("\n").map(line => line.split("\t")).find(([, found]) => found === ref)?.[0];
  if (there) return there === expected ? "TAG_PRESENT" : fail("TAG_DIFFERS");
  try {
    await git(["push", "--no-follow-tags", "--recurse-submodules=no", "--", origin, ref + ":" + ref], {timeout: 120_000});
  } catch (error) {
    // Someone made the tag between the look and the push: Git does not replace a tag without force.
    if (error instanceof Error && error.message === "GIT_REJECTED") return fail("TAG_DIFFERS");
    throw error;
  }
  return "TAG_PUSHED";
}

export async function tagGit(context: Context, action: TagAction): Promise<GitResult> {
  const {git, root} = context;
  const answer = async (): Promise<GitResult> => ({...await context.status(), tags: await list(git, 0)});
  switch (action.kind) {
    case "tags": return {root, tags: await list(git, action.offset ?? 0)};
    case "tagPreview": {
      await checked(git, action.name);
      const target = await commitOf(git, action.target ?? "HEAD");
      const subject = (await git(["log", "-1", "--format=%s", "--no-show-signature", target])).text.replace(HIDDEN, " ").trim();
      const object = await objectOf(git, action.name);
      return {root, tagPreview: {name: action.name, object: (object || null) as Row["object"] | null, target: target as Row["object"], targetSubject: cut(subject, 1000), exists: !!object}};
    }
    case "tagCreate": {
      await checked(git, action.name);
      if (await objectOf(git, action.name)) return fail("TAG_EXISTS");
      // Only a full hash: the preview resolved the name, and a branch that moved since must not move the tag.
      if (action.target !== undefined && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(action.target)) return fail("INVALID_TAG");
      const target = await commitOf(git, action.target ?? "HEAD");
      const identity = action.author ?? (await context.status()).author ?? fail("AUTHOR_REQUIRED");
      try {
        await git(["tag", "-a", "--no-sign", "--cleanup=whitespace", "-F", "-", "--", action.name, target], {input: action.message, author: identity});
      } catch (error) {
        // Without -f Git refuses a name that exists: one made between the look above and the tag.
        if (error instanceof Error && error.message === "GIT_REJECTED" && await objectOf(git, action.name)) return fail("TAG_EXISTS");
        throw error;
      }
      return answer();
    }
    case "tagDelete": {
      await checked(git, action.name);
      const current = await objectOf(git, action.name);
      if (!current) return fail("NOT_FOUND");
      if (current !== action.expected) return fail("STALE_TAG");
      // One atomic delete that holds only while the ref is still at the shown object.
      try { await git(["update-ref", "-d", "refs/tags/" + action.name, current]); }
      catch (error) { if (error instanceof Error && error.message === "GIT_REJECTED") return fail("STALE_TAG"); throw error; }
      return answer();
    }
    case "tagPush": {
      await checked(git, action.name);
      const origin = await context.origin();
      if (origin !== action.destination) return fail("REMOTE_MISMATCH");
      const outcome = await pushTag(git, origin, action.name, action.expected);
      return {...await context.status(), text: outcome};
    }
  }
}
