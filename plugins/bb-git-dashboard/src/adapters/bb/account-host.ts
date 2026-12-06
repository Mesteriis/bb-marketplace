import { addressOnHost } from "../../core/catalog/account-host.ts";
import { parseRemote } from "../../core/forge/remote-url.ts";
import { sshHostname } from "./ssh-config.ts";

/** The account an HTTPS command runs as: its username and the host of its server. */
export type AccountRef = {username: string; host: string};

/**
 * Refuses (ACCOUNT_HOST_MISMATCH) an address that is not on the account's `host[:port]` (the https port is compared too), before any command that would send the
 * account's username or ask the system credential helper for it. An ssh alias (a host without a dot) is written with the
 * host `ssh -G` names, as the catalog's listing does; one that cannot be resolved does not match. Nothing runs for an https address.
 */
export async function assertAccountHost(address: string, accountHost: string, resolveAlias: (alias: string) => Promise<string | null> = sshHostname) {
  const remote = parseRemote(address);
  let named = address;
  if (remote && remote.transport === "ssh" && !remote.host.includes(".") && !address.includes("://")) {
    const host = await resolveAlias(remote.host).catch(() => null);
    named = host ? "git@" + host + ":" + remote.path : "";
  }
  if (!named || !addressOnHost(named, accountHost)) throw new Error("ACCOUNT_HOST_MISMATCH");
}
