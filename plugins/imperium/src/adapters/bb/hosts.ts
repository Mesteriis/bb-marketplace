// Адаптер HostsPort поверх `bb.sdk.hosts.list` (P3C-05b, ADR-0004 B18, C-PORTS-1 1.3): только чтение списка машин.
// Архитектуры в типах SDK 0.6.255 нет, поле не вводится; неизвестное семейство ОС — `other`, ОС не сообщена — `null`.
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { adapterError, type CallOptions, type HostSummary, type HostsPort } from "../../core/ports/index.ts";
import { createHostReader } from "./host-read.ts";

export interface HostsSdk {
  readonly hosts: Pick<PluginBbSdk["hosts"], "list">;
}

export interface HostsAdapterDeps extends HostsSdk {
  readonly defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

const HostListSchema = z.array(
  z.object({
    id: z.string().min(1),
    name: z.string(),
    status: z.string(),
    os: z.object({ family: z.string() }).nullable(),
  }),
);

const FAMILIES: readonly string[] = ["linux", "macos", "windows", "other"];

function osFamilyOf(family: string | undefined): HostSummary["osFamily"] {
  if (family === undefined) return null;
  return FAMILIES.includes(family) ? (family as "linux" | "macos" | "windows" | "other") : "other";
}

export function createHostsAdapter(deps: HostsAdapterDeps): HostsPort {
  const read = createHostReader({ defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS });
  return {
    async listHosts(options?: CallOptions) {
      const raw = await read(options, (signal) => deps.hosts.list({ signal }));
      if (!raw.ok) return raw;
      const parsed = HostListSchema.safeParse(raw.value);
      if (!parsed.success) return { ok: false, error: adapterError("AdapterUnavailable", "host response does not match the hosts list") };
      const value: HostSummary[] = parsed.data.map((h) => ({
        id: h.id, name: h.name, osFamily: osFamilyOf(h.os?.family), connected: h.status === "connected",
      }));
      return { ok: true, value };
    },
  };
}
