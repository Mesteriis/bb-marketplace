import { z } from "zod";
import { civilDay } from "../../../core/time/calendar.ts";
import { remoteWorklog } from "../../../core/time/contract.ts";
import type { JiraTime } from "../../../core/time/contract.ts";

const propertyKey = "makosh-ledger.entry";
const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/;
const projectKey = /^[A-Z][A-Z0-9_]*$/;
const PAGE_SIZE = 100;
const root = "/rest/api/3";

const searchPage = z.object({
  issues: z.array(z.object({ key: z.string().regex(issueKey) })),
  isLast: z.boolean().optional(), nextPageToken: z.string().min(1).nullish(),
});
const jiraRow = z.object({
  id: z.string(), started: z.string(), updated: z.string(), timeSpentSeconds: z.number(),
  properties: z.array(z.object({ key: z.string(), value: z.unknown() })).default([]),
  author: z.object({ accountId: z.string() }).optional(),
});
const worklogPage = z.object({
  total: z.number().int().nonnegative(), startAt: z.number().int().nonnegative(), worklogs: z.array(jiraRow),
});

export type JiraCloudConnection = {
  /** Stable instance identifier used by the MacTower import mapping. */
  instance: string;
  projects: readonly string[];
  /** The authenticated Jira author whose work is recorded in Ledger. */
  accountId: string;
  /** An authenticated server-side transport scoped to this Jira instance. */
  request(path: string, init?: RequestInit): Promise<unknown>;
};

function timestamp(value: string) {
  return new Date(value).toISOString();
}

function adjacentDay(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);
}

function asRemote(instance: string, issueKey: string, row: z.infer<typeof jiraRow>, confirmedId?: string) {
  const marker = row.properties.find(property => property.key === propertyKey);
  return remoteWorklog.parse({
    instance, issueKey, remoteId: row.id, startedAt: timestamp(row.started),
    updatedAt: Date.parse(row.updated), seconds: row.timeSpentSeconds,
    correlationId: marker?.value ?? confirmedId ?? null,
  });
}

function post(body: unknown, signal?: AbortSignal): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal };
}

export function createJiraCloudTime(connections: readonly JiraCloudConnection[], timeZone: string): JiraTime {
  const byInstance = new Map(connections.map(connection => [connection.instance, connection]));
  if (byInstance.size !== connections.length || connections.some(connection =>
    !connection.instance.trim() || !connection.accountId.trim() || !connection.projects.length ||
    connection.projects.some(project => !projectKey.test(project)))) {
    throw new Error("Проверьте экземпляры Jira, учётные записи и ключи проектов.");
  }
  return {
    async list(window, signal) {
      const result = new Map<string, ReturnType<typeof asRemote>>();
      for (const connection of connections) {
        // Jira's JQL dates use the Jira account timezone. Widen the search,
        // then apply the Ledger timezone to each worklog's actual start.
        const jql = `project in (${connection.projects.join(",")}) AND worklogDate >= "${adjacentDay(window.from, -2)}" AND worklogDate <= "${adjacentDay(window.through, 2)}"`;
        const tokens = new Set<string>();
        const issues = new Set<string>();
        let token: string | undefined;
        do {
          signal?.throwIfAborted();
          const page = searchPage.parse(await connection.request(`${root}/search/jql`, post({
            jql, maxResults: PAGE_SIZE, fields: ["key"], nextPageToken: token,
          }, signal)));
          for (const issue of page.issues) issues.add(issue.key);
          token = page.nextPageToken ?? undefined;
          if ((token && tokens.has(token)) || (!token && page.isLast === false)) {
            throw new Error("Не удалось прочитать все страницы задач Jira.");
          }
          if (token) tokens.add(token);
        } while (token);
        for (const issue of issues) {
          let startAt = 0;
          for (;;) {
            signal?.throwIfAborted();
            const query = new URLSearchParams({ startAt: String(startAt), maxResults: String(PAGE_SIZE), expand: "properties" });
            const page = worklogPage.parse(await connection.request(`${root}/issue/${issue}/worklog?${query}`, { signal }));
            if (page.startAt !== startAt) throw new Error("Jira вернула неожиданную страницу списаний.");
            for (const row of page.worklogs) {
              if (row.author?.accountId !== connection.accountId) continue;
              const worklog = asRemote(connection.instance, issue, row);
              const day = civilDay(new Date(worklog.startedAt), timeZone);
              if (day >= window.from && day <= window.through) {
                result.set(JSON.stringify([connection.instance, row.id]), worklog);
              }
            }
            startAt += page.worklogs.length;
            if (startAt >= page.total) break;
            if (!page.worklogs.length) throw new Error("Не удалось прочитать все страницы списаний Jira.");
          }
        }
      }
      return [...result.values()];
    },
    async lookup(instance, remoteId, signal) {
      const connection = byInstance.get(instance);
      if (!connection) return { status: "unconfigured" };
      const numericId = Number(remoteId);
      if (!/^\d+$/.test(remoteId) || !Number.isSafeInteger(numericId) || numericId < 1) {
        throw new Error("Некорректный идентификатор списания Jira.");
      }
      signal?.throwIfAborted();
      const rows = jiraRow.extend({ issueId: z.string().regex(/^\d+$/) }).array().max(1).parse(
        await connection.request(`${root}/worklog/list?expand=properties`, post({ ids: [numericId] }, signal)),
      );
      const row = rows[0];
      if (!row) return { status: "missing" };
      if (row.id !== remoteId || !row.author) throw new Error("Jira вернула неполные данные о списании.");
      if (row.author.accountId !== connection.accountId) return { status: "missing" };
      const issue = z.object({ key: z.string().regex(issueKey) }).parse(
        await connection.request(`${root}/issue/${row.issueId}?fields=key`, { signal }),
      );
      if (!connection.projects.includes(issue.key.split("-")[0])) return { status: "missing" };
      return { status: "current", worklog: asRemote(instance, issue.key, row) };
    },
    async submit(draft, signal) {
      const { instance, issueKey: issue } = draft.jira;
      const connection = byInstance.get(instance);
      if (!connection || !issueKey.test(issue) || !connection.projects.includes(issue.split("-")[0])) {
        throw new Error("Задача не входит в настроенные проекты Jira.");
      }
      const body = {
        started: draft.startedAt.replace(/Z$/, "+0000"), timeSpentSeconds: draft.seconds,
        properties: [{ key: propertyKey, value: draft.id }],
        comment: draft.comment ? {
          version: 1, type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: draft.comment }] }],
        } : undefined,
      };
      signal?.throwIfAborted();
      const raw = await connection.request(`${root}/issue/${issue}/worklog?adjustEstimate=leave`, post(body, signal));
      return asRemote(instance, issue, jiraRow.parse(raw), draft.id);
    },
  };
}
