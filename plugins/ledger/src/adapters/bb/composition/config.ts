import { closeSync, fstatSync, openSync, readSync, constants } from "node:fs";
import { z } from "zod";
import { contractPolicy } from "../../../core/billing/contracts.ts";
import { id } from "../../../core/registry/model.ts";
import { financialSnapshot } from "../../../core/tax-planning/model.ts";
import { importMacTowerCalendar } from "../../../core/billing-fx/mactower-calendar.ts";
import type { JiraCloudConnection } from "../time/jira-cloud.ts";

const jiraInstance = z.strictObject({
  instance: id, projects: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/)).min(1).max(100),
  accountId: z.string().min(1).max(256),
  origin: z.url().refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".atlassian.net") && value === url.origin;
  }),
  credentialEnv: z.string().regex(/^LEDGER_JIRA_[A-Z0-9_]{1,60}$/),
});
const monthStart = z.iso.date().refine(day => day.endsWith("-01"));
const configSchema = z.strictObject({
  archive: id,
  contractId: id,
  policies: z.array(z.strictObject({ startsOn: monthStart, policy: contractPolicy })).max(100),
  calendar: z.unknown().optional(),
  jira: z.array(jiraInstance).max(10),
  projectIds: z.array(id).max(100),
  billingProjectId: id.optional(),
  tax: z.array(z.strictObject({
    taxpayerId: id, rule: z.string().min(1).max(40), from: z.iso.date(), through: z.iso.date(),
    component: z.enum(["advance", "balance"]).optional(), verifiedOn: z.iso.date(), snapshot: financialSnapshot,
  })).max(100),
}).refine(value => value.policies.every(({ policy }) => policy.contractId === value.contractId)
  && new Set(value.policies.map(entry => entry.startsOn)).size === value.policies.length
  && new Set(value.jira.map(entry => entry.instance)).size === value.jira.length
  && (!value.billingProjectId || value.projectIds.includes(value.billingProjectId))
  && value.tax.every(entry => entry.from <= entry.through));

function readConfig(path: string) {
  const maxBytes = 512 * 1024;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o077) !== 0) throw new Error();
    const bytes = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset > maxBytes) throw new Error();
    return configSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset))));
  } finally {
    closeSync(fd);
  }
}

export function ledgerConfig(path = process.env.LEDGER_AUTONAME_CONFIG) {
  let config: z.output<typeof configSchema> | undefined;
  try {
    if (path !== undefined) config = readConfig(path);
  } catch {
    throw new Error("Проверьте закрытый файл конфигурации Ledger.");
  }
  const jira: JiraCloudConnection[] = (config?.jira ?? []).map(({ origin, credentialEnv, ...connection }) => {
    const credential = process.env[credentialEnv];
    if (!credential || !/^[A-Za-z0-9+/=]{4,4096}$/.test(credential)) throw new Error("Проверьте серверное полномочие Jira.");
    return {
      ...connection,
      async request(path, init) {
        const url = new URL(path, origin);
        if (url.origin !== origin || !url.pathname.startsWith("/rest/api/3/")) throw new Error("Недопустимый маршрут Jira.");
        const headers = new Headers(init?.headers);
        headers.set("Authorization", `Basic ${credential}`);
        headers.set("Accept", "application/json");
        const timeout = AbortSignal.timeout(15_000);
        try {
          const response = await fetch(url, { ...init, headers, redirect: "error",
            signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
          if (response.ok) return await response.json() as unknown;
          await response.body?.cancel();
        } catch {
          init?.signal?.throwIfAborted();
        }
        throw new Error("Jira не подтвердила операцию.");
      },
    };
  });

  return {
    archive: config?.archive ?? "mactower",
    contractId: config?.contractId ?? "itq",
    billingProjectId: config?.billingProjectId,
    projectIds: new Set(config?.projectIds ?? []),
    policy(month: string) {
      return (config?.policies ?? []).filter(entry => entry.startsOn <= `${month}-01`)
        .sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0]?.policy ?? null;
    },
    calendar: (month: string) => importMacTowerCalendar(month, config?.calendar, config?.calendar !== undefined) ?? null,
    jira,
    tax: config?.tax ?? [],
  };
}
