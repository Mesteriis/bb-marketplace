import type { TestContext } from "node:test";
import type { createFakePluginHost } from "@get-bb/plugin-sdk/testing";

type Harness = ReturnType<typeof createFakePluginHost>["harness"];

/** In-memory Credential Vault behind `bb.sdk.plugins.callRpc`. Other plugins are unavailable. */
export function fakeVault(harness: Harness) {
  const secrets = new Map<string, string>();
  const state = { available: true };
  harness.sdk.stub("plugins.callRpc", (({ pluginId, method, input }: { pluginId: string; method: string; input: { ref: string; secret?: string } }) => {
    if (pluginId !== "makosh-credential-vault") throw new Error("Плагин недоступен в тесте.");
    if (!state.available) throw new Error("Credential Vault: locked");
    if (method === "experimental_get") return { secret: secrets.get(input.ref) ?? null };
    if (method === "experimental_put") {
      secrets.set(input.ref, input.secret!);
      return { stored: true };
    }
    if (method === "experimental_remove") return { removed: secrets.delete(input.ref) };
    throw new Error(method);
  }) as never);
  return { secrets, state };
}

type Worklog = { issueKey: string; id: string; started: string; seconds: number; accountId: string };
export type FakeSite = {
  authorization: string;
  accountId: string;
  displayName: string;
  projects: Record<string, string>;
  /** Keys the account cannot open even though they exist. */
  hidden?: string[];
  worklogs: Worklog[];
  /** HTTP status forced for every request. */
  status?: number;
  /** Never answers; the request ends only when its signal aborts. */
  hang?: boolean;
  /** Answers after this many milliseconds. */
  delayMs?: number;
};

export type JiraRequest = { origin: string; method: string; path: string; authorization: string | null; body: unknown };

/** Replaces global fetch with synthetic Atlassian sites; any other address fails the test. */
export function fakeJira(t: TestContext, sites: Record<string, FakeSite>) {
  const requests: JiraRequest[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null;
    requests.push({ origin: url.origin, method: init?.method ?? "GET", path: url.pathname + url.search,
      authorization: headers.get("authorization"), body });
    if (init?.redirect !== "error") throw new Error("Перенаправления должны быть запрещены.");
    const site = sites[url.origin];
    if (!site) throw new TypeError("fetch failed");
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
      status, headers: { "content-type": "application/json" },
    });
    if (site.hang) {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    }
    if (site.delayMs) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, site.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal!.reason);
        }, { once: true });
      });
    }
    if (site.status) return json({ errorMessages: ["synthetic"] }, site.status);
    if (headers.get("authorization") !== site.authorization) return json({}, 401);
    const visible = Object.keys(site.projects).filter(key => !site.hidden?.includes(key));
    const path = url.pathname;
    if (path === "/rest/api/3/myself") return json({ accountId: site.accountId, displayName: site.displayName });
    if (path === "/rest/api/3/search/jql") {
      const keys = /project in \(([^)]*)\)/.exec(String((body as { jql: string }).jql))?.[1].split(",") ?? [];
      const issues = [...new Set(site.worklogs.map(row => row.issueKey))]
        .filter(key => keys.includes(key.split("-")[0]) && visible.includes(key.split("-")[0]));
      return json({ issues: issues.map(key => ({ key })), isLast: true });
    }
    const worklog = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)\/worklog$/.exec(path);
    if (worklog) {
      const rows = site.worklogs.filter(row => row.issueKey === worklog[1]);
      return json({ total: rows.length, startAt: 0, worklogs: rows.map(row => ({
        id: row.id, started: row.started, updated: row.started, timeSpentSeconds: row.seconds,
        author: { accountId: row.accountId }, properties: [],
      })) });
    }
    if (path === "/rest/api/3/worklog/list") return json([]);
    const project = /^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]*)$/.exec(path);
    if (project) {
      return visible.includes(project[1]) ? json({ key: project[1], name: site.projects[project[1]] }) : json({}, 404);
    }
    if (path === "/rest/api/3/project/search") {
      const startAt = Number(url.searchParams.get("startAt") ?? 0);
      const maxResults = 2;
      const values = visible.slice(startAt, startAt + maxResults).map(key => ({ key, name: site.projects[key] }));
      return json({ startAt, maxResults, total: visible.length, isLast: startAt + maxResults >= visible.length, values });
    }
    return json({}, 404);
  });
  return requests;
}
