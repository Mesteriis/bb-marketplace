import { remoteWorklog } from "../../../core/time/contract.ts";
import type { JiraPosition, JiraTime, RemoteWorklog, Window } from "../../../core/time/contract.ts";

export function worklogKey(instance: string, remoteId: string) {
  return JSON.stringify([instance, remoteId]);
}

type KnownWorklog = Pick<RemoteWorklog, "instance" | "remoteId">;
type Position = JiraPosition | { status: "unknown" | "unchecked" };

export async function reconcileJira(
  jira: JiraTime,
  window: Window,
  imported: KnownWorklog[],
  linked: KnownWorklog[],
  signal?: AbortSignal,
) {
  const positions = new Map<string, Position>();
  let listUnavailable = false;
  let unavailable = new Set<string>();
  try {
    const partial = jira.listPartial ? await jira.listPartial(window, signal) : null;
    unavailable = new Set(partial?.unavailable);
    const listed = remoteWorklog.array().parse(partial ? partial.worklogs : await jira.list(window, signal));
    for (const worklog of listed) {
      const key = worklogKey(worklog.instance, worklog.remoteId);
      const previous = positions.get(key);
      if (previous?.status !== "current" || worklog.updatedAt >= previous.worklog.updatedAt) {
        positions.set(key, { status: "current", worklog });
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!imported.length) throw error;
    listUnavailable = true;
  }
  for (const { instance, remoteId } of [...imported, ...linked]) {
    const key = worklogKey(instance, remoteId);
    if (positions.has(key)) continue;
    if (unavailable.has(instance)) {
      positions.set(key, { status: "unknown" });
      continue;
    }
    if (jira.lookup && !listUnavailable) {
      try {
        const position = await jira.lookup(instance, remoteId, signal);
        if (position.status === "current") {
          const worklog = remoteWorklog.parse(position.worklog);
          if (worklog.instance !== instance || worklog.remoteId !== remoteId) {
            throw new Error("Jira вернула другой идентификатор списания.");
          }
        }
        positions.set(key, position);
        continue;
      } catch {
        signal?.throwIfAborted();
        positions.set(key, { status: "unknown" });
        continue;
      }
    }
    positions.set(key, { status: listUnavailable ? "unknown" : "unchecked" });
  }
  // Instances whose worklogs could not be confirmed; null when a failed listing cannot be attributed to one.
  const incomplete = listUnavailable ? null : new Set(unavailable);
  for (const [key, position] of positions) {
    if (position.status === "unknown" || position.status === "unchecked") incomplete?.add(JSON.parse(key)[0] as string);
  }
  return { positions, listUnavailable: listUnavailable || unavailable.size > 0, incomplete };
}
