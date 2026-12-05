import { buildPullDefaults, templateChoice, templateLocations, TEMPLATE_LIMIT, type PullDefaults } from "../../core/pull-defaults.ts";
import type { Forge } from "../../core/pulls/model.ts";
import type { GitRun } from "./git-process.ts";

/** Commits read for their messages (the closing keywords); the description lists the first thirty of them. */
const MESSAGE_LIMIT = 500;
const missing = [0, 1, 128];

/** The ref a pull request's base is counted from: the remote's branch of that name, else the local one; null when this copy has neither. */
async function resolveBase(git: GitRun, name: string): Promise<{ref: string; sha: string} | null> {
  for (const ref of ["refs/remotes/origin/" + name, "refs/heads/" + name]) {
    const {text, code} = await git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], {codes: missing});
    if (code === 0 && /^[0-9a-f]{40,64}$/.test(text.trim())) return {ref: ref.replace(/^refs\/(?:remotes|heads)\//, ""), sha: text.trim()};
  }
  return null;
}

/** The templates that exist at `at`, among the places the forge looks in, and the first readable one. */
async function readTemplate(git: GitRun, forge: Forge, at: string) {
  const {files, dir} = templateLocations(forge);
  const {text} = await git(["ls-tree", "-r", "-z", "--name-only", at, "--", ...files, ...(dir ? [dir] : [])], {codes: missing, limit: 1024 * 1024});
  const {path, others} = templateChoice(forge, text.split("\0").filter(Boolean));
  const candidates = path === null ? [] : [path, ...others];
  for (const [index, candidate] of candidates.entries()) {
    const size = await git(["cat-file", "-s", at + ":" + candidate], {codes: missing});
    if (size.code !== 0 || !(Number(size.text.trim()) <= TEMPLATE_LIMIT)) continue;
    const content = await git(["show", at + ":" + candidate], {codes: missing}).catch(() => null);
    if (content && content.code === 0) return {template: {path: candidate, text: content.text}, others: candidates.filter((_, other) => other !== index)};
  }
  return {template: null, others: candidates};
}

/**
 * Title, description, template and issue numbers for a pull request of the current branch into `base`. Local only: the
 * commits above the remote-tracking base (else the local one), the template as the base has it (else as HEAD has it).
 */
export async function pullDefaultsGit(git: GitRun, forge: Forge, baseName: string): Promise<PullDefaults> {
  const head = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], {codes: missing});
  const branch = head.code === 0 ? head.text.trim() : "";
  if (!branch) throw new Error("STALE_HEAD");
  const base = await resolveBase(git, baseName);
  let total = 0;
  const commits: {subject: string; body: string}[] = [];
  if (base) {
    total = Number((await git(["rev-list", "--count", base.sha + "..HEAD"])).text.trim()) || 0;
    const log = await git(["log", "--reverse", "--no-show-signature", "-n", String(MESSAGE_LIMIT), "--format=%x1e%s%x1f%b", base.sha + "..HEAD"], {limit: 4 * 1024 * 1024, truncate: true});
    for (const record of log.text.split("\x1e").filter(Boolean)) {
      const [subject = "", body = ""] = record.split("\x1f");
      commits.push({subject: subject.trim(), body: body.trim()});
    }
  }
  const {template, others} = await readTemplate(git, forge, base?.sha ?? "HEAD");
  return buildPullDefaults({forge, branch, total, commits, template, others, base: base?.ref ?? null});
}
