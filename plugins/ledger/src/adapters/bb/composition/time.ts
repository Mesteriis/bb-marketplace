import { businessContours } from "../../../core/registry/business-contours.ts";
import { isTimeZone } from "../../../core/time/time-zone.ts";
import type { Actor, RecordKind } from "../../../core/registry/model.ts";
import type { JiraTime, ResolveTarget, Target } from "../../../core/time/contract.ts";
import type { createRegistryStore } from "../registry/store.ts";
import { carriesInstance } from "../jira/gateway.ts";

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

type RegistryReader = Pick<ReturnType<typeof createRegistryStore>, "list">;

function* records(registry: RegistryReader, actor: Actor, kind: RecordKind) {
  let after: number | undefined;
  do {
    const page = registry.list(actor, kind, { after, limit: 100 });
    yield* page.items;
    after = page.next ?? undefined;
  } while (after !== undefined);
}

export function ledgerTimeZone(registry: RegistryReader, actor: Actor): string {
  const fallback = "Europe/Moscow";
  try {
    const contours = businessContours([
      ...records(registry, actor, "client"),
      ...records(registry, actor, "contract"),
      ...records(registry, actor, "settlement"),
    ]);
    const businesses = [...records(registry, actor, "business")].filter(
      business => business.kind === "business" && contours.get(business.id)?.has("autonomo"),
    );
    const [business] = businesses;
    if (businesses.length === 1 && business.kind === "business" && business.timeZone && isTimeZone(business.timeZone)) {
      return business.timeZone;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function resolveLedgerTarget(registry: ReturnType<typeof createRegistryStore>, actor: Actor): ResolveTarget {
  return ({ day, jira, taskId }) => {
    const issueKey = jira?.issueKey ?? taskId;
    if (!issueKey) return [];
    const projectKey = issueKey.match(/^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/)?.[1];
    if (jira && !projectKey) return [];

    const projects = [...records(registry, actor, "project")].filter(project => project.kind === "project")
      .filter(project => project.jiraProjectKey === projectKey && (!jira || project.jiraInstance === jira.instance))
      // A stored instance name the time contract cannot carry gives no target instead of breaking the answer.
      .filter(project => project.jiraInstance === undefined || carriesInstance(project.jiraInstance));
    if (!projects.length) return [];
    const contracts = [...records(registry, actor, "contract")].filter(contract => contract.kind === "contract");
    const result: Target[] = [];
    for (const project of projects) {
      for (const contract of contracts) {
        if (contract.clientId !== project.clientId ||
            !registry.rateOn(actor, { contractId: contract.id, projectId: project.id, on: day })) continue;
        result.push({
          projectId: project.id, contractId: contract.id, taskId: taskId ?? issueKey,
          jira: project.jiraInstance ? { instance: project.jiraInstance, issueKey } : null,
        });
      }
    }
    return result.sort((a, b) => compareIds(a.projectId, b.projectId) || compareIds(a.contractId, b.contractId));
  };
}


// The time service can write after a Jira await. Check before returning data
// to that service so a revoked request cannot finalize or assign a worklog.
export function guardJira(jira: JiraTime, requireSession: () => void): JiraTime {
  const { lookup, listPartial } = jira;
  return {
    listPartial: listPartial && (async (window, signal) => {
      requireSession();
      const result = await listPartial(window, signal);
      requireSession();
      return result;
    }),
    async list(window, signal) {
      requireSession();
      const result = await jira.list(window, signal);
      requireSession();
      return result;
    },
    async submit(draft, signal) {
      requireSession();
      const result = await jira.submit(draft, signal);
      requireSession();
      return result;
    },
    lookup: lookup && (async (instance, id, signal) => {
      requireSession();
      const result = await lookup(instance, id, signal);
      requireSession();
      return result;
    }),
  };
}
