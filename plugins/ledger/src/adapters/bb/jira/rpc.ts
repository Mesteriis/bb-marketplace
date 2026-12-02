import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { RegistryError, id, jiraConnection as connection, registryRecord, type Actor, type JiraConnection } from "../../../core/registry/model.ts";
import type { createRegistryStore } from "../registry/store.ts";
import type { createJiraGateway } from "./gateway.ts";
import { KeyStoreUnavailable, type JiraKeyStore } from "./keys.ts";
import { JiraConnectionError } from "./gateway.ts";

const apiToken = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const status = z.strictObject({ state: z.string(), label: z.string() });
const saved = z.strictObject({ connection: registryRecord, status });

export const jiraConnectionsContract = defineRpcContract({
  "jira.connections": {
    input: z.strictObject({ clientId: id.optional() }),
    output: z.strictObject({
      items: z.array(saved),
      file: z.array(z.strictObject({ instance: z.string(), origin: z.string(), projects: z.array(z.string()), overridden: z.boolean() })),
    }),
  },
  "jira.connection.save": {
    input: z.strictObject({ connection, expected: connection.optional(), apiToken: apiToken.optional() }),
    output: saved,
  },
  "jira.connection.disable": { input: z.strictObject({ id, expected: connection }), output: saved },
  "jira.connection.check": {
    input: z.strictObject({ id }),
    output: z.strictObject({
      status, account: z.string().nullable(), projects: z.array(z.strictObject({ key: z.string(), available: z.boolean() })),
    }),
  },
});

export const jiraProjectsContract = defineRpcContract({
  "jira.projects": {
    input: z.strictObject({ clientId: id, instance: z.string().trim().min(1).max(500) }),
    output: z.strictObject({ projects: z.array(z.strictObject({ key: z.string(), name: z.string() })) }),
  },
});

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
      let record: JiraConnection;
      try {
        record = asConnection(expected ? registry.update(author, input, expected) : registry.add(author, input));
      } catch (error) {
        refuse(error);
      }
            try {
        if (record.disabled) await keys.remove(record.id, context.experimental_signal);
        else if (apiToken) await keys.put(record.id, apiToken, context.experimental_signal);
      } catch (error) {
        if (error instanceof KeyStoreUnavailable) {
          throw new experimental_PluginRpcRefusal({ code: "conflict",
            message: "Подключение сохранено, но ключ не записан: хранилище ключей недоступно." });
        }
        throw error;
      }
      return result(record, context.experimental_signal);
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
    async "jira.projects"({ clientId, instance }, context) {
      try {
        return { projects: await gateway.projects(clientId, instance, context.experimental_signal) };
      } catch (error) {
        refuse(error);
      }
    },
  });
}
