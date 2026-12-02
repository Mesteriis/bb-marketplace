import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { RegistryError, registryRecord, type Actor, type JiraConnection } from "../../../core/registry/model.ts";
import { jiraConnectionSchemas, jiraProjectSchemas } from "./contract.ts";
import type { createRegistryStore } from "../registry/store.ts";
import type { createJiraGateway } from "./gateway.ts";
import { KeyStoreUnavailable, type JiraKeyStore } from "./keys.ts";
import { JiraConnectionError } from "./gateway.ts";

export const jiraConnectionsContract = defineRpcContract(jiraConnectionSchemas);
export const jiraProjectsContract = defineRpcContract(jiraProjectSchemas);

function uniqueId(base: string, taken: ReadonlySet<string>) {
  let id = base;
  for (let attempt = 2; taken.has(id); attempt++) id = `${base.slice(0, 120)}-${attempt}`;
  return id;
}

type Registry = Pick<ReturnType<typeof createRegistryStore>, "add" | "update">;

function refuse(error: unknown): never {
  if (error instanceof RegistryError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
  if (error instanceof JiraConnectionError) throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
  if (error instanceof KeyStoreUnavailable) throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
  throw error;
}

/** Owner RPC for the client card: connection records in the registry, keys in the key store. */
export function registerJiraConnections(registryBb: BbPluginApi, timeBb: BbPluginApi, { registry, keys, gateway, actor }: {
  registry: Registry;
  keys: JiraKeyStore;
  gateway: ReturnType<typeof createJiraGateway>;
  actor: () => Actor;
}) {
  async function result(record: JiraConnection, signal: AbortSignal) {
    return { connection: record, status: await gateway.status(record, signal) };
  }
  function asConnection(record: unknown) {
    const value = registryRecord.parse(record);
    if (value.kind !== "jiraConnection") throw new Error("Повреждён тип подключения Jira.");
    return value;
  }

  registryBb.rpc.register(jiraConnectionsContract, {
    async "jira.connections"({ clientId }, context) {
      actor();
      try {
        const items = [];
        for (const record of gateway.connections()) {
          if (clientId === undefined || record.clientId === clientId) items.push(await result(record, context.experimental_signal));
        }
        return { items, file: gateway.fileConnections() };
      } catch (error) {
        refuse(error);
      }
    },
    async "jira.connection.save"({ connection: input, expected, apiToken }, context) {
      const author = actor();
      const signal = context.experimental_signal;
      let candidate = input;
      if (!expected) {
        // IDs are unique across the profile, not per client; a new connection never inherits a key left under its reference.
        candidate = { ...input, id: uniqueId(input.id, new Set(gateway.connections().map(record => record.id))) };
        try {
          await keys.remove(candidate.id, signal);
        } catch (error) {
          if (error instanceof KeyStoreUnavailable) {
            throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Хранилище ключей недоступно: подключение не сохранено." });
          }
          throw error;
        }
      }
      let record: JiraConnection;
      try {
        record = asConnection(expected ? registry.update(author, candidate, expected) : registry.add(author, candidate));
      } catch (error) {
        refuse(error);
      }
      let warning: string | undefined;
      try {
        if (record.disabled) await keys.remove(record.id, signal);
        else if (apiToken) await keys.put(record.id, apiToken, signal);
      } catch (error) {
        if (!(error instanceof KeyStoreUnavailable)) throw error;
        warning = "Подключение сохранено, но ключ не записан: хранилище ключей недоступно. Откройте «Изменить» и введите ключ ещё раз.";
      }
      return { ...await result(record, signal), ...(warning ? { warning } : {}) };
    },
    async "jira.connection.disable"({ id: connectionId, expected }, context) {
      const author = actor();
      let record: JiraConnection;
      try {
        if (expected.id !== connectionId) throw new RegistryError("invalid", "Подключение не совпадает с ожидаемым.");
        record = asConnection(registry.update(author, { ...expected, disabled: true }, expected));
      } catch (error) {
        refuse(error);
      }
      gateway.forget(record.id);
      try {
        await keys.remove(record.id, context.experimental_signal);
      } catch (error) {
        if (error instanceof KeyStoreUnavailable) {
          throw new experimental_PluginRpcRefusal({ code: "conflict",
            message: "Подключение отключено, но ключ не удалён: хранилище ключей недоступно." });
        }
        throw error;
      }
      return result(record, context.experimental_signal);
    },
    async "jira.connection.check"({ id: connectionId }, context) {
      actor();
      try {
        return await gateway.check(connectionId, context.experimental_signal);
      } catch (error) {
        refuse(error);
      }
    },
  });

  timeBb.rpc.register(jiraProjectsContract, {
    async "jira.notices"({ clientId }, context) {
      const { notices } = await gateway.known(context.experimental_signal, { unchecked: true });
      return { notices: notices.filter(notice => clientId === undefined || notice.clientId === clientId) };
    },
    async "jira.projects"({ clientId, instance }, context) {
      try {
        return { projects: await gateway.projects(clientId, instance, context.experimental_signal) };
      } catch (error) {
        refuse(error);
      }
    },
  });
}
