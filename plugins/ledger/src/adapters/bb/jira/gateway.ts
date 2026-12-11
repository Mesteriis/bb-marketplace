import { createHash } from "node:crypto";
import { z } from "zod";
import type { JiraConnection } from "../../../core/registry/model.ts";
import { id as timeId, type JiraTime, type RemoteWorklog } from "../../../core/time/contract.ts";
import { createJiraCloudTime, type JiraCloudConnection } from "../time/jira-cloud.ts";
import { KeyStoreUnavailable, type JiraKeyStore } from "./keys.ts";
import { OfflineRefusal, isOffline, outbound, withoutNetwork } from "./outbound.ts";
import { JiraRequestError, jiraFailure, jiraTransport, type JiraFailure, type JiraRequest } from "./transport.ts";
import { zoneNow, type ZoneSource } from "../../../core/time/calendar.ts";

/**
 * How long a Jira failure (a refused or unanswered `/myself`, a failed
 * listing) is remembered before the next calendar read asks Jira again.
 * "Проверить подключение" always asks at once.
 */
export const JIRA_FAILURE_MEMORY_MS = 60_000;

export type ConnectionState = "connected" | "unchecked" | "missing_key" | "disabled" | "vault_unavailable"
  | "rejected" | "unreachable" | "timeout" | "forbidden" | "invalid_instance" | "project_denied";
export type ConnectionStatus = { state: ConnectionState; label: string };
export type JiraNotice = {
  clientId: string; clientName: string; instance: string; kind: "disconnected" | "failing" | "unchecked"; reason: string;
};
/** A `LEDGER_AUTONAME_CONFIG` connection: a fallback for instances without a registry connection. */
export type FileJiraConnection = JiraCloudConnection & { origin: string };

const labels: Record<Exclude<ConnectionState, "project_denied">, string> = {
  connected: "подключено", unchecked: "не проверено", missing_key: "ключ не задан", disabled: "отключено",
  vault_unavailable: "хранилище ключей недоступно", rejected: "Jira не приняла почту и ключ",
  unreachable: "Jira не отвечает", timeout: "Jira не ответила вовремя", forbidden: "Jira запретила доступ",
  invalid_instance: "недопустимое имя инстанса",
};

/** Whether the time contract can carry this instance name unchanged (stored names may predate the format). */
export function carriesInstance(instance: string) {
  const parsed = timeId.safeParse(instance);
  return parsed.success && parsed.data === instance;
}

/** Wait for a shared promise, but stop waiting when this caller's own signal aborts. */
function waitFor<T>(shared: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return shared;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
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

/**
 * - `ready`: usable now;
 * - `off`: disabled by the owner; Jira is not consulted, as before connections existed;
 * - `unavailable`: an enabled connection that cannot be used: no key, no key store, Jira refused or did not answer;
 * - `unknown`: an enabled connection not probed yet, seen only when reading without the network.
 */
type Resolved =
  | { kind: "ready"; clientId?: string; cloud: JiraCloudConnection; recordId?: string; fingerprint?: string }
  | { kind: "off"; clientId: string; status: ConnectionStatus }
  | { kind: "unavailable"; clientId: string; status: ConnectionStatus }
  | { kind: "unknown"; clientId: string };

type Account = { fingerprint: string; accountId: string; displayName: string | null };
type Problem = { fingerprint: string; status: ConnectionStatus; at: number };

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
 * read from the key store per call and kept only in local variables. The
 * account ID is cached per connection until its address, email or key
 * changes (compared by a SHA-256 fingerprint); failures are remembered for
 * {@link JIRA_FAILURE_MEMORY_MS}. Connections are resolved in parallel and
 * concurrent `/myself` requests for one connection share one request.
 */
export function createJiraGateway({ registry, keys, file, timeZone, warn, timeoutMs, now = Date.now }: {
  registry: JiraRegistryView;
  keys: JiraKeyStore;
  file: readonly FileJiraConnection[];
  timeZone: ZoneSource;
  warn(message: string): void;
  /** Per-request Jira deadline; the transport default when absent. */
  timeoutMs?: number;
  now?: () => number;
}) {
  const accounts = new Map<string, Account>();
  const problems = new Map<string, Problem>();
  const pending = new Map<string, { fingerprint: string; probe: Promise<Account | ConnectionStatus> }>();
  /** The last successful listing per instance and window, for screen loads that must not ask Jira. */
  const listed = new Map<string, { fingerprint?: string; rows: RemoteWorklog[] }>();
  const listingKey = (instance: string, window: { from: string; through: string }) => JSON.stringify([instance, window.from, window.through]);
  /** The last key-store answer per connection, without the key: a fingerprint or why it cannot be used. */
  const lastAccess = new Map<string, { fingerprint: string } | { status: ConnectionStatus }>();
  /** Never runs: inside a screen load `outbound` refuses it; outside one it is not handed out. */
  const refused: JiraRequest = () => outbound(async () => { throw new OfflineRefusal(); });

  function projectKeys(clientId: string, instance: string) {
    return [...new Set(registry.projects().flatMap(project => project.clientId === clientId &&
      project.jiraInstance === instance && project.jiraProjectKey ? [project.jiraProjectKey] : []))];
  }

  type Access =
    | { open: false; status: ConnectionStatus; off: boolean; unknown?: boolean }
    | { open: true; fingerprint: string; request: JiraRequest };

  async function credential(record: JiraConnection, signal?: AbortSignal): Promise<Access> {
    if (record.disabled) return { open: false, status: status("disabled"), off: true };
    if (!carriesInstance(record.instance)) return { open: false, status: status("invalid_instance"), off: false };
    let key: string | null;
    try {
      key = await keys.get(record.id, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof OfflineRefusal) {
        // A screen load: answer from the last key-store reading of this connection, if any.
        const last = lastAccess.get(record.id);
        if (!last) return { open: false, status: status("unchecked"), off: false, unknown: true };
        return "status" in last ? { open: false, status: last.status, off: false } : { open: true, fingerprint: last.fingerprint, request: refused };
      }
      if (error instanceof KeyStoreUnavailable) {
        lastAccess.set(record.id, { status: status("vault_unavailable") });
        return { open: false, status: status("vault_unavailable"), off: false };
      }
      throw error;
    }
    if (!key) {
      lastAccess.set(record.id, { status: status("missing_key") });
      return { open: false, status: status("missing_key"), off: false };
    }
    const fingerprint = createHash("sha256").update(`${record.origin}\n${record.email}\n${key}`).digest("hex");
    const request = jiraTransport(record.origin, `Basic ${Buffer.from(`${record.email}:${key}`).toString("base64")}`, timeoutMs);
    lastAccess.set(record.id, { fingerprint });
    return { open: true, fingerprint, request };
  }

  const transient = (problem: Problem | undefined, fingerprint: string): problem is Problem =>
    problem?.fingerprint === fingerprint && problem.status.state !== "project_denied";
  const recent = (problem: Problem | undefined, fingerprint: string): problem is Problem =>
    transient(problem, fingerprint) && now() - problem.at < JIRA_FAILURE_MEMORY_MS;

  function fail(record: JiraConnection, fingerprint: string, failure: ConnectionStatus) {
    problems.set(record.id, { fingerprint, status: failure, at: now() });
    warn(`Jira ${record.instance}: ${failure.label}`);
  }

  function clear(id: string) {
    if (problems.get(id)?.status.state !== "project_denied") problems.delete(id);
  }

  /** The account for these credentials; a status when Jira refused or did not answer. */
  async function account(record: JiraConnection, fingerprint: string, request: JiraRequest, signal?: AbortSignal, fresh = false) {
    const cached = accounts.get(record.id);
    if (!fresh && cached?.fingerprint === fingerprint) return cached;
    const problem = problems.get(record.id);
    if (!fresh && recent(problem, fingerprint)) return problem.status;
    // A screen load never probes; `outbound` would refuse anyway, and a refusal must not be shared or remembered.
    if (isOffline()) return status("unchecked");
    const running = pending.get(record.id);
    if (running?.fingerprint === fingerprint) return waitFor(running.probe, signal);
    // Shared by every concurrent caller, so it runs under the transport deadline only, not one caller's signal.
    const probe = (async (): Promise<Account | ConnectionStatus> => {
      try {
        const me = myself.parse(await request("/rest/api/3/myself"));
        const value = { fingerprint, accountId: me.accountId, displayName: me.displayName ?? null };
        accounts.set(record.id, value);
        clear(record.id);
        return value;
      } catch (error) {
        if (error instanceof OfflineRefusal) return status("unchecked");
        accounts.delete(record.id);
        const failure = failureStatus(jiraFailure(error));
        fail(record, fingerprint, failure);
        return failure;
      }
    })();
    pending.set(record.id, { fingerprint, probe });
    void probe.finally(() => {
      if (pending.get(record.id)?.probe === probe) pending.delete(record.id);
    });
    return waitFor(probe, signal);
  }

  async function resolveRecord(record: JiraConnection, signal?: AbortSignal): Promise<Resolved> {
    const { clientId } = record;
    const access = await credential(record, signal);
    if (!access.open) {
      if (access.unknown) return { kind: "unknown", clientId };
      return access.off ? { kind: "off", clientId, status: access.status } : { kind: "unavailable", clientId, status: access.status };
    }
    const cached = accounts.get(record.id);
    let me: Account | ConnectionStatus | undefined = cached?.fingerprint === access.fingerprint ? cached : undefined;
    if (!me && isOffline()) {
      const problem = problems.get(record.id);
      return transient(problem, access.fingerprint) ? { kind: "unavailable", clientId, status: problem.status } : { kind: "unknown", clientId };
    }
    me ??= await account(record, access.fingerprint, access.request, signal);
    if ("state" in me) {
      return me.state === "unchecked" ? { kind: "unknown", clientId } : { kind: "unavailable", clientId, status: me };
    }
    return { kind: "ready", clientId, recordId: record.id, fingerprint: access.fingerprint, cloud: {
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
    const records = registry.connections();
    const resolved = await Promise.all(records.map(record => resolveRecord(record, signal)));
    const result = new Map<string, Resolved>(records.map((record, index) => [record.instance, resolved[index]!]));
    for (const entry of file) {
      if (!result.has(entry.instance)) result.set(entry.instance, { kind: "ready", cloud: entry });
    }
    return result;
  }

  async function listOne(instance: string, resolved: Resolved, window: { from: string; through: string }, signal?: AbortSignal) {
    if (resolved.kind === "off") return null;
    if (resolved.kind !== "ready") return "unavailable" as const;
    if (!resolved.cloud.projects.length) return null;
    const id = resolved.recordId;
    if (id && recent(problems.get(id), resolved.fingerprint!)) return "unavailable" as const;
    if (isOffline()) {
      const last = listed.get(listingKey(instance, window));
      return last && last.fingerprint === resolved.fingerprint ? last.rows : "unavailable" as const;
    }
    try {
      const rows = await createJiraCloudTime([resolved.cloud], zoneNow(timeZone)).list(window, signal);
      if (id) clear(id);
      listed.set(listingKey(instance, window), { fingerprint: resolved.fingerprint, rows });
      return rows;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof OfflineRefusal) return "unavailable" as const;
      const failure = failureStatus(jiraFailure(error));
      const record = id ? registry.connections().find(item => item.id === id) : undefined;
      if (record) fail(record, resolved.fingerprint!, failure);
      else warn(`Jira ${instance}: ${failure.label}`);
      return "unavailable" as const;
    }
  }

  async function listPartial(window: { from: string; through: string }, signal?: AbortSignal) {
    const entries = [...await snapshot(signal)];
    const outcomes = await Promise.all(entries.map(([instance, resolved]) => listOne(instance, resolved, window, signal)));
    const worklogs: RemoteWorklog[] = [];
    const unavailable: string[] = [];
    outcomes.forEach((outcome, index) => {
      if (outcome === "unavailable") unavailable.push(entries[index]![0]);
      else if (outcome) worklogs.push(...outcome);
    });
    return { worklogs, unavailable };
  }

  const time: JiraTime = {
    listPartial,
    async list(window, signal) {
      return (await listPartial(window, signal)).worklogs;
    },
    async lookup(instance, remoteId, signal) {
      // A screen load answers "unknown" for every worklog it did not list.
      if (isOffline()) throw new OfflineRefusal();
      const resolved = await resolveInstance(instance, signal);
      if (resolved?.kind === "unavailable") throw new JiraConnectionError(resolved.status.label);
      if (resolved?.kind === "unknown") throw new JiraConnectionError(labels.unchecked);
      if (resolved?.kind !== "ready" || !resolved.cloud.projects.length) return { status: "unconfigured" };
      return createJiraCloudTime([resolved.cloud], zoneNow(timeZone)).lookup!(instance, remoteId, signal);
    },
    async submit(draft, signal) {
      const resolved = await resolveInstance(draft.jira.instance, signal);
      if (resolved?.kind !== "ready" || !resolved.cloud.projects.length) throw new JiraConnectionError("Jira для задачи не подключена.");
      return createJiraCloudTime([resolved.cloud], zoneNow(timeZone)).submit(draft, signal);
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

  /** Known state without asking Jira: one parallel pass over the key store and memory. */
  async function known(signal?: AbortSignal, { unchecked = false } = {}) {
    const resolved = await withoutNetwork(() => snapshot(signal));
    const seen = new Map<string, string>();
    for (const project of registry.projects()) {
      if (project.jiraInstance && project.jiraProjectKey && !seen.has(project.jiraInstance)) {
        seen.set(project.jiraInstance, project.clientId);
      }
    }
    const notices: JiraNotice[] = [];
    let usable = false;
    for (const [instance, projectClient] of seen) {
      const state = resolved.get(instance);
      const clientId = state?.clientId ?? projectClient;
      const clientName = registry.clientName(clientId) ?? clientId;
      const notice = (kind: JiraNotice["kind"], reason: string) => notices.push({ clientId, clientName, instance, kind, reason });
      if (!state) notice("disconnected", "Jira не подключена");
      else if (state.kind === "off") notice("disconnected", "подключение отключено");
      else if (state.kind === "unavailable") notice("failing", state.status.label);
      else {
        usable = true;
        if (state.kind === "unknown" && unchecked) notice("unchecked", labels.unchecked);
        const problem = state.kind === "ready" && state.recordId ? problems.get(state.recordId) : undefined;
        if (state.kind === "ready" && transient(problem, state.fingerprint!)) notice("failing", problem.status.label);
      }
    }
    notices.sort((a, b) => a.clientName.localeCompare(b.clientName, "ru") || a.instance.localeCompare(b.instance));
    return { notices, unusable: seen.size > 0 && !usable };
  }

  return {
    time,
    connections: () => registry.connections(),
    status: connectionStatus,
    find,
    known,
    /** Run `work` (a screen catalog) without Jira requests: unprobed connections count as unavailable. */
    withoutNetwork,
    /** Why this client's month close must wait: its enabled connections that do not work. */
    async blocker(clientId: string, signal?: AbortSignal) {
      const failing = (await known(signal)).notices.filter(notice => notice.kind === "failing" && notice.clientId === clientId);
      if (!failing.length) return null;
      return `${failing.map(notice => `Jira клиента «${notice.clientName}» (подключение ${notice.instance}) не работает: ${notice.reason}`)
        .join("; ")}. Расчёт и закрытие месяца невозможны, пока подключение не заработает или не будет отключено.`;
    },
    forget(id: string) {
      accounts.delete(id);
      problems.delete(id);
      pending.delete(id);
    },
    /** Fallback connections from the configuration file; `overridden` when the registry owns the instance. */
    fileConnections() {
      const owned = new Set(registry.connections().map(record => record.instance));
      return file.map(({ instance, origin, projects }) => ({ instance, origin, projects: [...projects], overridden: owned.has(instance) }));
    },
    async check(id: string, signal?: AbortSignal) {
      const record = find(id);
      const access = await credential(record, signal);
      if (!access.open) return { status: access.status, account: null, projects: [] };
      const me = await account(record, access.fingerprint, access.request, signal, true);
      if ("state" in me) return { status: me, account: null, projects: [] };
      const outcomes = await Promise.all(projectKeys(record.clientId, record.instance).map(async key => {
        try {
          await access.request(`/rest/api/3/project/${encodeURIComponent(key)}`, { signal });
          return { key, available: true, failure: null };
        } catch (error) {
          signal?.throwIfAborted();
          const failure = jiraFailure(error);
          return { key, available: false, failure: failure === "forbidden" || failure === "missing" ? null : failure };
        }
      }));
      const broken = outcomes.find(outcome => outcome.failure);
      const projects = outcomes.filter(outcome => !outcome.failure).map(({ key, available }) => ({ key, available }));
      if (broken?.failure) {
        const result = failureStatus(broken.failure);
        fail(record, access.fingerprint, result);
        return { status: result, account: me.displayName, projects };
      }
      const missing = projects.filter(project => !project.available).map(project => project.key);
      if (missing.length) problems.set(record.id, { fingerprint: access.fingerprint, status: denied(missing), at: now() });
      else problems.delete(record.id);
      return { status: missing.length ? denied(missing) : status("connected"), account: me.displayName, projects };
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
  };
}
