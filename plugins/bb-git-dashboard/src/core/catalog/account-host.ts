// Which account an origin belongs to, by the server's host. No I/O. The origin passed in is the address Git itself
// reports for the copy's `origin` (`git remote get-url origin`), never one read out of `.git/config` by hand.
import { parseRemote } from "../forge/remote-url.ts";

/** The host an account's server is reached at: the host of its origin, lower case, a forge API host (`api.…`) as its web host. */
export function accountHostOf(accountOrigin: string): string | null {
  try { return new URL(accountOrigin).hostname.toLowerCase().replace(/^api\./, ""); } catch { return null; }
}

/** Whether an address (https, ssh or scp form, an ssh alias already written with its host) is on the account's host. */
export function addressOnHost(address: string, host: string): boolean {
  const remote = parseRemote(address);
  return remote !== null && remote.host === host.replace(/^api\./, "").toLowerCase();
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
