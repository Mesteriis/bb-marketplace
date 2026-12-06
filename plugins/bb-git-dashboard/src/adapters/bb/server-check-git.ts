// The Git half of the background server check, on the machine that holds the copy. It asks the server which commits its
// branches are at and compares the copy's branch with the answer; it writes nothing to the copy.
//
// The process that carries the account's credential never sees the copy: the address is read from the copy's config as
// text, checked, and `git ls-remote` runs with `/` as its working directory, with no repository, no system or global config and the
// protocol and credential settings the plugin's other network commands use. So no key of the copy's config (`http.<url>.*`,
// `remote.<name>.*`, `url.<x>.insteadOf`, a proxy, `core.sshCommand`, an `include`) can take part.
import { backgroundRemote } from "../../core/server-check.ts";
import { gitRunner, type Transport } from "./git-process.ts";

const refuse = (code: string): never => { throw new Error(code); };
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** The most branches one answer carries; a branch past it reads as absent on the server (silence). */
const MAX_HEADS = 5000;

export type ServerCheckInput = {
  /** The copy as given; `validate` checks it (the safe-config check) and returns Git's own root. */
  validate(): Promise<string>;
  hosts: string[];
  /** Each account's server and the username its credential is kept under (an https address uses the one for its host). */
  https: {host: string; username: string}[];
  /** False when a copy of the same repository was already asked this cycle: only the local half is read. */
  network: boolean;
  signal?: AbortSignal;
  /** For tests only: the host never passes it, so no client or agent can. The address the server is asked at instead, over a local path. */
  test?: {address?: string};
};
export type ServerCheckOutput = {branch: string | null; localSha: string | null; heads: Record<string, string> | null};

/** The longest branch name kept: the host's answer schema takes no longer key, and one such name must not fail the whole check. */
const MAX_NAME = 250;

/**
 * `git ls-remote --heads` of `url`, returns the branches by name (as own properties of a plain object). It runs with `/` as
 * its working directory and as the ceiling for the repository search: Git looks for `/.git`, which nobody can create without
 * root, so there is no repository, and no folder that another process could prepare first. No system or global config.
 */
export async function lsRemoteHeads(url: string, transport: Transport | undefined, signal?: AbortSignal): Promise<Record<string, string>> {
  const run = gitRunner("/", signal, transport);
  const {text} = await run(["ls-remote", "--heads", "--", url], {timeout: 60_000, limit: 4 * 1024 * 1024, truncate: true, ceiling: "/"});
  const found: [string, string][] = [];
  for (const line of text.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (!sha || !ref?.startsWith("refs/heads/") || !SHA.test(sha)) continue;
    const name = ref.slice("refs/heads/".length);
    if (name.length > MAX_NAME) continue;
    if (found.length < MAX_HEADS) found.push([name, sha]);
  }
  return Object.fromEntries(found);
}

export async function serverCheck(input: ServerCheckInput): Promise<ServerCheckOutput> {
  const {signal} = input;
  const project = await input.validate();
  const git = gitRunner(project, signal);
  // Local half, read only: the branch and the commit its remote-tracking branch is at (no network, no credential).
  // A name longer than the answer schema takes (Git allows it) reads as no branch: silence, not a failed check every cycle.
  const named = (await git(["symbolic-ref", "--quiet", "--short", "HEAD"], {codes: [0, 1]})).text.trim() || null;
  const branch = named !== null && named.length <= MAX_NAME ? named : null;
  const tracked = branch === null ? "" : (await git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + branch], {codes: [0, 1]})).text.trim();
  const localSha = SHA.test(tracked) ? tracked : null;
  // The address, as text: exactly one value, an https, ssh or scp address on a host an account is for.
  const urls = (await git(["config", "--local", "--no-includes", "--get-all", "remote.origin.url"], {codes: [0, 1]})).text.split("\n").filter(Boolean);
  if (urls.length === 0) refuse("NO_ORIGIN");
  const url = urls.length === 1 ? urls[0]! : refuse("UNSUITABLE_REMOTE");
  const remote = backgroundRemote(url, input.hosts) ?? refuse("UNSUITABLE_REMOTE");
  if (!input.network) return {branch, localSha, heads: null};
  const account = remote.transport === "https" ? input.https.find(entry => entry.host === remote.host) : undefined;
  const transport: Transport = remote.transport === "ssh" ? {ssh: true}
    : account ? {username: account.username, helper: "osxkeychain"} : refuse("ACCOUNT_TRANSPORT_REQUIRED");
  if ("helper" in transport && process.platform !== "darwin") refuse("CREDENTIAL_HELPER_UNAVAILABLE");
  const address = input.test?.address;
  return {branch, localSha, heads: await lsRemoteHeads(address ?? url, address ? undefined : transport, signal)};
}
