import { createHash } from "node:crypto";
import { z } from "zod";
import type { JiraConnection } from "../../../core/registry/model.ts";
import type { JiraTime, RemoteWorklog } from "../../../core/time/contract.ts";
import { createJiraCloudTime, type JiraCloudConnection } from "../time/jira-cloud.ts";
import { KeyStoreUnavailable, type JiraKeyStore } from "./keys.ts";
import { JiraRequestError, jiraFailure, jiraTransport, type JiraFailure, type JiraRequest } from "./transport.ts";

export type ConnectionState = "connected" | "unchecked" | "missing_key" | "disabled" | "vault_unavailable"
  | "rejected" | "unreachable" | "timeout" | "forbidden" | "project_denied";
export type ConnectionStatus = { state: ConnectionState; label: string };
export type JiraNotice = { clientName: string; instance: string; kind: "disconnected" | "failing"; reason: string };
/** A `LEDGER_AUTONAME_CONFIG` connection: a fallback for instances without a registry connection. */
export type FileJiraConnection = JiraCloudConnection & { origin: string };

const labels: Record<Exclude<ConnectionState, "project_denied">, string> = {
  connected: "подключено", unchecked: "не проверено", missing_key: "ключ не задан", disabled: "отключено",
  vault_unavailable: "хранилище ключей недоступно", rejected: "Jira не приняла почту и ключ",
  unreachable: "Jira не отвечает", timeout: "Jira не ответила вовремя", forbidden: "Jira запретила доступ",
};
const status = (state: Exclude<ConnectionState, "project_denied">): ConnectionStatus => ({ state, label: labels[state] });
const denied = (keys: readonly string[]): ConnectionStatus =>
  ({ state: "project_denied", label: `нет доступа к проекту ${keys.join(", ")}` });
const failureStatus = (failure: JiraFailure) => status(failure === "missing" ? "unreachable" : failure);

type Project = { clientId: string; jiraInstance?: string; jiraProjectKey?: string };
export type JiraRegistryView = {
  connections(): readonly JiraConnection[];
  projects(): readonly Project[];
  clientName(id: string): string | undefined;
};

type Resolved =
  | { kind: "ready"; clientId?: string; cloud: JiraCloudConnection; recordId?: string }
  | { kind: "unconfigured"; clientId?: string; status: ConnectionStatus }
  | { kind: "unavailable"; clientId?: string; status: ConnectionStatus };

const myself = z.object({ accountId: z.string().min(1).max(256), displayName: z.string().max(500).optional() });
const projectPage = z.object({
  values: z.array(z.object({ key: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/), name: z.string().max(500) })),
  isLast: z.boolean().optional(),
});

export class JiraConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JiraConnectionError";
  }
}

/**
 * Builds Jira clients from the registry connections at call time. Keys are
 * read from the key store per call and kept only in local variables; the
 * account ID and the last known failure are cached per connection until its
 * address, email or key changes (compared by a SHA-256 fingerprint).
 */
export function createJiraGateway({ registry, keys, file, timeZone, warn }: {
  registry: JiraRegistryView;
  keys: JiraKeyStore;
  file: readonly FileJiraConnection[];
  timeZone: string;
  warn(message: string): void;
}) {
  const accounts = new Map<string, { fingerprint: string; accountId: string; displayName: string | null }>();
  const problems = new Map<string, { fingerprint: string; status: ConnectionStatus }>();
  const fingerprints = new Map<string, string>();

  function projectKeys(clientId: string, instance: string) {
    return [...new Set(registry.projects().flatMap(project => project.clientId === clientId &&
      project.jiraInstance === instance && project.jiraProjectKey ? [project.jiraProjectKey] : []))];
  }

  type Access =
    | { open: false; status: ConnectionStatus; unavailable: boolean }
    | { open: true; fingerprint: string; request: JiraRequest };

  async function credential(record: JiraConnection, signal?: AbortSignal): Promise<Access> {
    if (record.disabled) return { open: false, status: status("disabled"), unavailable: false };
    let key: string | null;
    try {
      key = await keys.get(record.id, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof KeyStoreUnavailable) return { open: false, status: status("vault_unavailable"), unavailable: true };
      throw error;
    }
    if (!key) return { open: false, status: status("missing_key"), unavailable: false };
    const fingerprint = createHash("sha256").update(`${record.origin}\n${record.email}\n${key}`).digest("hex");
    const request = jiraTransport(record.origin, `Basic ${Buffer.from(`${record.email}:${key}`).toString("base64")}`);
    fingerprints.set(record.id, fingerprint);
    return { open: true, fingerprint, request };
  }

  function remember(id: string, fingerprint: string, value: ConnectionStatus | null) {
    if (value) problems.set(id, { fingerprint, status: value });
    else problems.delete(id);
  }

  async function account(record: JiraConnection, fingerprint: string, request: JiraRequest, signal?: AbortSignal, fresh = false) {
    const cached = accounts.get(record.id);
    if (cached?.fingerprint === fingerprint && !fresh) return cached;
    try {
      const me = myself.parse(await request("/rest/api/3/myself", { signal }));
      const value = { fingerprint, accountId: me.accountId, displayName: me.displayName ?? null };
      accounts.set(record.id, value);
      if (problems.get(record.id)?.status.state !== "project_denied") remember(record.id, fingerprint, null);
      return value;
    } catch (error) {
      signal?.throwIfAborted();
      accounts.delete(record.id);
      const failure = failureStatus(jiraFailure(error));
      remember(record.id, fingerprint, failure);
      warn(`Jira ${record.instance}: ${failure.label}`);
      return failure;
    }
  }

  async function resolveRecord(record: JiraConnection, signal?: AbortSignal): Promise<Resolved> {
    const { clientId } = record;
    const access = await credential(record, signal);
    if (!access.open) {
      return access.unavailable ? { kind: "unavailable", clientId, status: access.status } : { kind: "unconfigured", clientId, status: access.status };
    }
    const me = await account(record, access.fingerprint, access.request, signal);
    if ("state" in me) return { kind: "unavailable", clientId, status: me };
    return { kind: "ready", clientId, recordId: record.id, cloud: {
      instance: record.instance, projects: projectKeys(clientId, record.instance), accountId: me.accountId, request: access.request,
    } };
  }

  async function resolveInstance(instance: string, signal?: AbortSignal): Promise<Resolved | undefined> {
    const record = registry.connections().find(item => item.instance === instance);
    if (record) return resolveRecord(record, signal);
    const entry = file.find(item => item.instance === instance);
    return entry && { kind: "ready", cloud: entry };
  }

  async function snapshot(signal?: AbortSignal) {
    const result = new Map<string, Resolved>();
    for (const record of registry.connections()) result.set(record.instance, await resolveRecord(record, signal));
    for (const entry of file) {
      if (!result.has(entry.instance)) result.set(entry.instance, { kind: "ready", cloud: entry });
    }
    return result;
  }

  async function listPartial(window: { from: string; through: string }, signal?: AbortSignal) {
    const worklogs: RemoteWorklog[] = [];
    const unavailable: string[] = [];
    for (const [instance, resolved] of await snapshot(signal)) {
      if (resolved.kind === "unavailable") {
        unavailable.push(instance);
        continue;
      }
      if (resolved.kind !== "ready" || !resolved.cloud.projects.length) continue;
      try {
        worklogs.push(...await createJiraCloudTime([resolved.cloud], timeZone).list(window, signal));
        const id = resolved.recordId;
        if (id && problems.get(id)?.status.state !== "project_denied") problems.delete(id);
      } catch (error) {
        signal?.throwIfAborted();
        unavailable.push(instance);
        const failure = failureStatus(jiraFailure(error));
        const id = resolved.recordId;
        const fingerprint = id && fingerprints.get(id);
        if (id && fingerprint) remember(id, fingerprint, failure);
        warn(`Jira ${instance}: ${failure.label}`);
      }
    }
    return { worklogs, unavailable };
  }

  const time: JiraTime = {
    listPartial,
    async list(window, signal) {
      return (await listPartial(window, signal)).worklogs;
    },
    async lookup(instance, remoteId, signal) {
      const resolved = await resolveInstance(instance, signal);
      if (resolved?.kind === "unavailable") throw new JiraConnectionError(resolved.status.label);
      if (resolved?.kind !== "ready" || !resolved.cloud.projects.length) return { status: "unconfigured" };
      return createJiraCloudTime([resolved.cloud], timeZone).lookup!(instance, remoteId, signal);
    },
    async submit(draft, signal) {
      const resolved = await resolveInstance(draft.jira.instance, signal);
      if (resolved?.kind !== "ready" || !resolved.cloud.projects.length) throw new JiraConnectionError("Jira для задачи не подключена.");
      return createJiraCloudTime([resolved.cloud], timeZone).submit(draft, signal);
    },
  };

  async function connectionStatus(record: JiraConnection, signal?: AbortSignal): Promise<ConnectionStatus> {
    const access = await credential(record, signal);
    if (!access.open) return access.status;
    const problem = problems.get(record.id);
    if (problem?.fingerprint === access.fingerprint) return problem.status;
    return accounts.get(record.id)?.fingerprint === access.fingerprint ? status("connected") : status("unchecked");
  }

  function find(id: string) {
    const record = registry.connections().find(item => item.id === id);
    if (!record) throw new JiraConnectionError("Подключение Jira не найдено.");
    return record;
  }

  function configured() {
    return file.length > 0 || registry.connections().some(record => !record.disabled);
  }

  return {
    time,
    connections: () => registry.connections(),
    status: connectionStatus,
    find,
    forget(id: string) {
      accounts.delete(id);
      problems.delete(id);
      fingerprints.delete(id);
    },
    /** Fallback connections from the configuration file; `overridden` when the registry owns the instance. */
    fileConnections() {
      const owned = new Set(registry.connections().map(record => record.instance));
      return file.map(({ instance, origin, projects }) => ({ instance, origin, projects: [...projects], overridden: owned.has(instance) }));
    },
    /** True when at least one Jira instance can be used without a live request. */
    configured,
    async check(id: string, signal?: AbortSignal) {
      const record = find(id);
      const access = await credential(record, signal);
      if (!access.open) return { status: access.status, account: null, projects: [] };
      const me = await account(record, access.fingerprint, access.request, signal, true);
      if ("state" in me) return { status: me, account: null, projects: [] };
      const projects: { key: string; available: boolean }[] = [];
      for (const key of projectKeys(record.clientId, record.instance)) {
        try {
          await access.request(`/rest/api/3/project/${encodeURIComponent(key)}`, { signal });
          projects.push({ key, available: true });
        } catch (error) {
          signal?.throwIfAborted();
          const failure = jiraFailure(error);
          if (failure !== "forbidden" && failure !== "missing") {
            const result = failureStatus(failure);
            remember(record.id, access.fingerprint, result);
            return { status: result, account: me.displayName, projects };
          }
          projects.push({ key, available: false });
        }
      }
      const missing = projects.filter(project => !project.available).map(project => project.key);
      const result = missing.length ? denied(missing) : status("connected");
      remember(record.id, access.fingerprint, missing.length ? result : null);
      return { status: result, account: me.displayName, projects };
    },
    /** Every project the connection's account can see, for the project form. */
    async projects(clientId: string, instance: string, signal?: AbortSignal) {
      const record = registry.connections().find(item => item.instance === instance && item.clientId === clientId && !item.disabled);
      if (!record) throw new JiraConnectionError("Подключение Jira не найдено у клиента.");
      const access = await credential(record, signal);
      if (!access.open) {
        throw new JiraConnectionError(access.status.state === "missing_key" ? "Ключ API не задан." : "Хранилище ключей недоступно.");
      }
      const me = await account(record, access.fingerprint, access.request, signal);
      if ("state" in me) throw new JiraConnectionError(`${me.label}.`);
      const result: { key: string; name: string }[] = [];
      try {
        for (let page = 0; page < 40; page++) {
          const query = new URLSearchParams({ startAt: String(result.length), maxResults: "50", orderBy: "key" });
          const { values, isLast } = projectPage.parse(await access.request(`/rest/api/3/project/search?${query}`, { signal }));
          result.push(...values.map(({ key, name }) => ({ key, name })));
          if (isLast !== false || !values.length) return result;
        }
      } catch (error) {
        signal?.throwIfAborted();
        throw new JiraConnectionError(error instanceof JiraRequestError ? error.message : "Jira вернула неожиданный ответ.");
      }
      throw new JiraConnectionError("Jira вернула слишком много страниц проектов.");
    },
    async notices(signal?: AbortSignal): Promise<JiraNotice[]> {
      const resolved = await snapshot(signal);
      const seen = new Map<string, string>();
      for (const project of registry.projects()) {
        if (project.jiraInstance && project.jiraProjectKey && !seen.has(project.jiraInstance)) {
          seen.set(project.jiraInstance, project.clientId);
        }
      }
      const notices: JiraNotice[] = [];
      for (const [instance, projectClient] of seen) {
        const state = resolved.get(instance);
        const clientName = registry.clientName(state?.clientId ?? projectClient) ?? instance;
        if (!state) notices.push({ clientName, instance, kind: "disconnected", reason: "Jira не подключена" });
        else if (state.kind === "unconfigured") {
          notices.push({ clientName, instance, kind: "disconnected",
            reason: state.status.state === "disabled" ? "подключение отключено" : state.status.label });
        } else if (state.kind === "unavailable") notices.push({ clientName, instance, kind: "failing", reason: state.status.label });
        else if (state.recordId) {
          const problem = problems.get(state.recordId);
          if (problem && problem.status.state !== "project_denied") {
            notices.push({ clientName, instance, kind: "failing", reason: problem.status.label });
          }
        }
      }
      return notices.sort((a, b) => a.clientName.localeCompare(b.clientName, "ru") || a.instance.localeCompare(b.instance));
    },
    /** True when Jira-linked projects exist and none of their instances can be used. */
    async unusable(signal?: AbortSignal) {
      const resolved = await snapshot(signal);
      const instances = new Set(registry.projects().flatMap(project => project.jiraInstance ? [project.jiraInstance] : []));
      if (!instances.size) return !configured();
      return ![...instances].some(instance => resolved.get(instance)?.kind === "ready");
    },
  };
}
