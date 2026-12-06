// Which account an origin belongs to, by the server's host. No I/O. The origin passed in is the address Git itself
// reports for the copy's `origin` (`git remote get-url origin`), never one read out of `.git/config` by hand.
import { parseRemote } from "../forge/remote-url.ts";

/**
 * Where an account's server is reached: the host of its origin, lower case, with `:port` when the port is not the default
 * 443. Only GitHub's own API host `api.github.com` stands for its web host `github.com` (as `cloneUrl` does); a self-hosted
 * forge named `api.…` is that name.
 */
export function accountHostOf(accountOrigin: string): string | null {
  try {
    const url = new URL(accountOrigin);
    if (url.hostname === "api.github.com") return "github.com";
    return url.port ? url.hostname + ":" + url.port : url.hostname;
  } catch { return null; }
}

/**
 * Whether an address (https, ssh or scp form, an ssh alias already written with its host) is on the account's `host[:port]`.
 * An https address must also be on the account's port (443 when none is written); the port of ssh is a different service
 * and is not compared.
 */
export function addressOnHost(address: string, host: string): boolean {
  const remote = parseRemote(address);
  if (!remote) return false;
  const [name, port] = host.toLowerCase().split(":");
  return remote.host === name && (remote.transport !== "https" || (remote.port ?? 443) === Number(port ?? 443));
}

/**
 * The account an HTTPS origin is fetched with: one of the accounts of its server that lists the repository, else the first
 * of them; none for any other origin (ssh uses the user's keys, not an account).
 */
export function pickAccount<T extends {id: string; origin: string}>(origin: string, accounts: readonly T[], listedBy: readonly string[]): T | undefined {
  const remote = parseRemote(origin);
  if (remote?.transport !== "https") return undefined;
  const onServer = accounts.filter(entry => addressOnHost(origin, accountHostOf(entry.origin) ?? ""));
  return onServer.find(entry => listedBy.includes(entry.id)) ?? onServer[0];
}
