import { z } from "zod";
import { id, jiraConnection, registryRecord } from "../../../core/registry/model.ts";

/** Write-only: printable ASCII without spaces. Never part of an output schema. */
const apiToken = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const status = z.strictObject({ state: z.string(), label: z.string() });
export const savedConnection = z.strictObject({ connection: registryRecord, status, warning: z.string().optional() });
export const connectionCheck = z.strictObject({
  status, account: z.string().nullable(), projects: z.array(z.strictObject({ key: z.string(), available: z.boolean() })),
});
export const jiraProjectList = z.strictObject({ projects: z.array(z.strictObject({ key: z.string(), name: z.string() })) });
export const jiraNotice = z.strictObject({
  clientId: z.string(), clientName: z.string(), instance: z.string(), kind: z.enum(["disconnected", "failing", "unchecked"]), reason: z.string(),
});

/** Registry-scope methods for the client card. */
export const jiraConnectionSchemas = {
  "jira.connections": {
    input: z.strictObject({ clientId: id.optional() }),
    output: z.strictObject({
      items: z.array(savedConnection),
      file: z.array(z.strictObject({ instance: z.string(), origin: z.string(), projects: z.array(z.string()), overridden: z.boolean() })),
    }),
  },
  "jira.connection.save": {
    input: z.strictObject({ connection: jiraConnection, expected: jiraConnection.optional(), apiToken: apiToken.optional() }),
    output: savedConnection,
  },
  "jira.connection.disable": { input: z.strictObject({ id, expected: jiraConnection }), output: savedConnection },
  "jira.connection.check": { input: z.strictObject({ id }), output: connectionCheck },
} as const;

/** Time-scope methods: the project form's Jira projects and the known connection problems. */
export const jiraProjectSchemas = {
  "jira.notices": { input: z.strictObject({ clientId: id.optional() }), output: z.strictObject({ notices: z.array(jiraNotice) }) },
  "jira.projects": { input: z.strictObject({ clientId: id, instance: z.string().trim().min(1).max(500) }), output: jiraProjectList },
} as const;
