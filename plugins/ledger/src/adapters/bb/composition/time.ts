import type { Actor } from "../../../core/registry/model.ts";
import type { JiraTime, ResolveTarget, Target } from "../../../core/time/contract.ts";
import type { createRegistryStore } from "../registry/store.ts";

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function resolveLedgerTarget(registry: ReturnType<typeof createRegistryStore>, actor: Actor): ResolveTarget {
  function* records(kind: "project" | "contract") {
    let after: number | undefined;
    do {
      const page = registry.list(actor, kind, { after, limit: 100 });
      yield* page.items;
      after = page.next ?? undefined;
    } while (after !== undefined);
  }

  return ({ day, jira, taskId }) => {
    const issueKey = jira?.issueKey ?? taskId;
    if (!issueKey) return [];
    const projectKey = issueKey.match(/^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/)?.[1];
    if (jira && !projectKey) return [];

    const projects = [...records("project")].filter(project => project.kind === "project")
      .filter(project => project.jiraProjectKey === projectKey && (!jira || project.jiraInstance === jira.instance));
    if (!projects.length) return [];
    const contracts = [...records("contract")].filter(contract => contract.kind === "contract");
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
  const lookup = jira.lookup;
  return {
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
