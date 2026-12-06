import { buildPullDefaults, templateChoice, templateLocations, TEMPLATE_LIMIT, type PullDefaults } from "../../core/pull-defaults.ts";
import type { Forge } from "../../core/pulls/model.ts";
import type { GitRun } from "./git-process.ts";

/** The newest commits whose messages are searched for closing keywords; the description lists the first thirty of the branch, from its start. */
const MESSAGE_LIMIT = 500;
const LISTED = 30;
/** Output cap for the list of commit hashes of a branch: its oldest ones come first, so a cut loses the newest only. */
const HASH_LIST_LIMIT = 4 * 1024 * 1024;
const missing = [0, 1, 128];

/** The ref a pull request's base is counted from: the remote's branch of that name, else the local one; null when this copy has neither. */
async function resolveBase(git: GitRun, name: string): Promise<{ref: string; sha: string} | null> {
  for (const ref of ["refs/remotes/origin/" + name, "refs/heads/" + name]) {
    const {text, code} = await git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], {codes: missing});
    if (code === 0 && /^[0-9a-f]{40,64}$/.test(text.trim())) return {ref: ref.replace(/^refs\/(?:remotes|heads)\//, ""), sha: text.trim()};
  }
  return null;
}

type Message = {subject: string; body: string};

/** Subject and body of the commits a `git log` selection names, in the order Git gives them. */
async function messages(git: GitRun, selection: string[]): Promise<Message[]> {
  const log = await git(["log", "--no-show-signature", "--format=%x1e%s%x1f%b", ...selection], {limit: 4 * 1024 * 1024, truncate: true});
  return log.text.split("\x1e").filter(Boolean).map(record => {
    const [subject = "", body = ""] = record.split("\x1f");
    return {subject: subject.trim(), body: body.trim()};
  });
}

/** The templates that exist at `at`, among the places the forge looks in, and the first readable one. */
async function readTemplate(git: GitRun, forge: Forge, at: string) {
  const {files, dir} = templateLocations(forge);
  const {text} = await git(["ls-tree", "-r", "-z", at, "--", ...files, ...(dir ? [dir] : [])], {codes: missing, limit: 1024 * 1024});
  // Only regular files are templates: a symbolic link (mode 120000) would be read as the text of its target's name, a submodule is not a file.
  const regular = text.split("\0").flatMap(entry => {
    const match = /^(100644|100755) blob [0-9a-f]+\t([\s\S]+)$/.exec(entry);
    return match ? [match[2]!] : [];
  });
  const {path, others} = templateChoice(forge, regular);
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
  let commits: Message[] = [];
  let scanned: Message[] = [];
  if (base) {
    total = Number((await git(["rev-list", "--count", base.sha + "..HEAD"])).text.trim()) || 0;
    // The list starts at the branch's first commit; messages of the newest ones are searched too, so an issue closed in either is found.
    const hashes = (await git(["rev-list", "--reverse", base.sha + "..HEAD"], {limit: HASH_LIST_LIMIT, truncate: true})).text.split("\n").filter(line => /^[0-9a-f]{40,64}$/.test(line)).slice(0, LISTED);
    if (hashes.length) commits = await messages(git, ["--no-walk=unsorted", ...hashes]);
    if (total > LISTED) scanned = await messages(git, ["-n", String(MESSAGE_LIMIT), base.sha + "..HEAD"]);
  }
  const {template, others} = await readTemplate(git, forge, base?.sha ?? "HEAD");
  return buildPullDefaults({forge, branch, total, commits, scanned, template, others, base: base?.ref ?? null});
}
