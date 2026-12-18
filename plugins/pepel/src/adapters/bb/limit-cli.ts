/**
 * The host's built-in thread limit, read, and released to `auto`, through `bb concurrency-limit`.
 * The Plugin SDK has no API for it: the limits belong to BB's own
 * concurrency-limit plugin, whose CLI is the supported way in.
 */
import { z } from "zod";
import type { RunCommand } from "./run-command";

const statusSchema = z.object({
  hosts: z.array(
    z.object({
      id: z.string(),
      automaticLimit: z.number().int().nonnegative(),
      effectiveLimit: z.number().int().nonnegative(),
      override: z.number().int().nonnegative().nullable(),
    }),
  ),
});

const HOST_ID = /^host_[A-Za-z0-9]{4,64}$/;
const MAX_LIMIT = 999;

export interface HostLimit {
  hostId: string;
  /** The limit set for this host, or null while it follows the automatic one. */
  override: number | null;
  /** What BB enforces now. */
  effective: number;
  /** One thread per available processor: what `auto` means for this host. */
  automatic: number;
}

export interface LimitCli {
  /** Null when `bb` fails, prints something unexpected, or the host cannot be told apart. */
  read(): Promise<HostLimit | null>;
  /** Sets the host's override; false when the value is refused or `bb` does not accept it. */
  set(hostId: string, limit: number): Promise<boolean>;
  /** Hands the host's limit back to BB (`auto`); false when the id is not a host id or `bb` does not accept it. */
  setAuto(hostId: string): Promise<boolean>;
}

/**
 * `chosenHostId` returns the configured host id, or "" for "the only one":
 * BB does not say which host is the server's own, so with several hosts the
 * user names it.
 */
export function createLimitCli(run: RunCommand, bb: string, chosenHostId: () => string | Promise<string>): LimitCli {
  return {
    async read() {
      let stdout: string;
      try {
        const result = await run(bb, ["concurrency-limit", "status", "--json"]);
        if (result.code !== 0) return null;
        stdout = result.stdout;
      } catch {
        return null;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        return null;
      }
      const status = statusSchema.safeParse(parsed);
      if (!status.success) return null;
      const chosen = await chosenHostId();
      const hosts = status.data.hosts;
      const host = chosen === "" ? (hosts.length === 1 ? hosts[0] : undefined) : hosts.find((entry) => entry.id === chosen);
      if (host === undefined) return null;
      return { hostId: host.id, override: host.override, effective: host.effectiveLimit, automatic: host.automaticLimit };
    },
    async set(hostId, limit) {
      if (!HOST_ID.test(hostId) || !Number.isInteger(limit) || limit < 0 || limit > MAX_LIMIT) return false;
      try {
        const result = await run(bb, ["concurrency-limit", "host", hostId, String(limit), "--json"]);
        return result.code === 0;
      } catch {
        return false;
      }
    },
    async setAuto(hostId) {
      if (!HOST_ID.test(hostId)) return false;
      try {
        const result = await run(bb, ["concurrency-limit", "host", hostId, "auto", "--json"]);
        return result.code === 0;
      } catch {
        return false;
      }
    },
  };
}
