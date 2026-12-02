import type { Actor } from "../../../core/registry/model.ts";
import type { JiraTime, ResolveTarget } from "../../../core/time/contract.ts";
import type { createRegistryStore } from "../registry/store.ts";
import type { ledgerConfig } from "./config.ts";

export function resolveLedgerTarget(registry: ReturnType<typeof createRegistryStore>, actor: Actor,
  config: ReturnType<typeof ledgerConfig>): ResolveTarget {
  return ({ day, jira, taskId }) => {
    const issueKey = jira?.issueKey ?? taskId;
    const projectKey = issueKey?.match(/^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/)?.[1];
    if (!issueKey || !projectKey) return [];
    const result = [];
    let after: number | undefined;
    do {
      const page = registry.list(actor, "project", { after, limit: 100 });
      for (const project of page.items) {
        if (project.kind !== "project" || !config.projectIds.has(project.id) ||
            !project.jiraInstance || project.jiraProjectKey !== projectKey ||
            (jira && project.jiraInstance !== jira.instance)) continue;
        if (!registry.rateOn(actor, { contractId: config.contractId, projectId: project.id, on: day })) continue;
        result.push({ projectId: project.id, contractId: config.contractId, taskId: taskId ?? issueKey,
          jira: { instance: project.jiraInstance, issueKey } });
      }
      after = page.next ?? undefined;
    } while (after !== undefined);
    return result;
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
