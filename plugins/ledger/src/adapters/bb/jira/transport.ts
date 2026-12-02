import { outbound } from "./outbound.ts";

export type JiraFailure = "rejected" | "forbidden" | "missing" | "timeout" | "unreachable";

const messages: Record<JiraFailure, string> = {
  rejected: "Jira не приняла почту и ключ.",
  forbidden: "Jira запретила доступ.",
  missing: "Jira не нашла запрошенный объект.",
  timeout: "Jira не ответила вовремя.",
  unreachable: "Jira не отвечает.",
};

/** A Jira failure with a fixed message: never the response body, the address or the credential. */
export class JiraRequestError extends Error {
  readonly failure: JiraFailure;

  constructor(failure: JiraFailure) {
    super(messages[failure]);
    this.name = "JiraRequestError";
    this.failure = failure;
  }
}

export function jiraFailure(error: unknown): JiraFailure {
  return error instanceof JiraRequestError ? error.failure : "unreachable";
}

export type JiraRequest = (path: string, init?: RequestInit) => Promise<unknown>;

/**
 * An authenticated transport bound to one Atlassian Cloud origin. Only
 * `/rest/api/3/` on that origin is reachable, redirects fail, and every
 * request has a 15 second deadline.
 */
export function jiraTransport(origin: string, authorization: string, timeoutMs = 15_000): JiraRequest {
  return (path, init) => outbound(async () => {
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/rest/api/3/")) throw new Error("Недопустимый маршрут Jira.");
    const headers = new Headers(init?.headers);
    headers.set("Authorization", authorization);
    headers.set("Accept", "application/json");
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers, redirect: "error",
        signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    } catch {
      init?.signal?.throwIfAborted();
      throw new JiraRequestError(timeout.aborted ? "timeout" : "unreachable");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new JiraRequestError(response.status === 401 ? "rejected" : response.status === 403 ? "forbidden"
        : response.status === 404 ? "missing" : "unreachable");
    }
    try {
      return await response.json() as unknown;
    } catch {
      init?.signal?.throwIfAborted();
      throw new JiraRequestError(timeout.aborted ? "timeout" : "unreachable");
    }
  });
}
