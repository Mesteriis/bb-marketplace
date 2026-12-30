// Проверка топологии Г2 (ADR-0011 §2.1 п.4): сервер агентов — другой, host агентов не входит в `hosts` сервера Империума.
// Невозможность проверить = П. Топология — настройка, не граница: одна она Г не даёт (см. mode.ts).
import type { TopologyInput } from "./probe-port.ts";

export type TopologyReason = "same_server" | "agent_host_listed" | "topology_unverifiable" | "host_mismatch";
export interface TopologyVerdict {
  readonly confirmed: boolean;
  readonly reason: TopologyReason | null;
}

export function checkTopology(input: TopologyInput): TopologyVerdict {
  const { imperiumServerId, agentServerId, imperiumHosts, agentHostId, requestedHostId } = input;
  const unknown = (v: unknown): boolean => typeof v !== "string" || v === "";
  if (!Array.isArray(imperiumHosts) || unknown(imperiumServerId) || unknown(agentServerId) || unknown(agentHostId) || unknown(requestedHostId)) return { confirmed: false, reason: "topology_unverifiable" };
  if (agentHostId !== requestedHostId) return { confirmed: false, reason: "host_mismatch" };
  if (imperiumServerId === agentServerId) return { confirmed: false, reason: "same_server" };
  if (imperiumHosts.includes(agentHostId)) return { confirmed: false, reason: "agent_host_listed" };
  return { confirmed: true, reason: null };
}
