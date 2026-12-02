import type { Actor, RecordKind, RegistryRecord } from "../../../core/registry/model.ts";
import type { createRegistryStore } from "../registry/store.ts";
import type { JiraRegistryView } from "./gateway.ts";

type RegistryReader = Pick<ReturnType<typeof createRegistryStore>, "list">;

/** Reads connections, projects and client names from the registry at call time. */
export function registryJiraView(registry: RegistryReader, actor: Actor, available: boolean): JiraRegistryView {
  function all<K extends RecordKind>(kind: K) {
    if (!available) return [];
    const items: RegistryRecord[] = [];
    let after: number | undefined;
    do {
      const page = registry.list(actor, kind, { after, limit: 100 });
      items.push(...page.items);
      after = page.next ?? undefined;
    } while (after !== undefined);
    return items.filter((item): item is Extract<RegistryRecord, { kind: K }> => item.kind === kind);
  }
  return {
    connections: () => all("jiraConnection"),
    projects: () => all("project"),
    clientName: id => all("client").find(client => client.id === id)?.name,
  };
}
