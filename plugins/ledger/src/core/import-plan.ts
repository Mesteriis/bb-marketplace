export type Invoice = {
  archive: string;
  year: number;
  number: number;
  period: string;
  currency: string;
  minor: string;
  record: Uint8Array;
  recordHash: string;
  pdf: Uint8Array;
  pdfHash: string;
};

export type Worklog = {
  connection: string;
  instance: string;
  remoteId: string;
  updatedAt: number;
  details: {
    issueId: string;
    issueKey: string;
    space: string;
    day: string;
    seconds: number;
    startedAt: number | null;
  } | null;
};

export type Action = "insert" | "update" | "same" | "stale" | "conflict";
export type Snapshot = { archive: string; invoices: Invoice[]; worklogs: Worklog[] };

export function invoiceAction(incoming: Invoice, currentHash: string | undefined): Action {
  if (currentHash === undefined) return "insert";
  return incoming.recordHash === currentHash ? "same" : "conflict";
}

export function worklogAction(incoming: Worklog, current: Worklog | undefined): Action {
  if (current === undefined) return "insert";
  if (current.updatedAt > incoming.updatedAt) return "stale";
  if (current.updatedAt < incoming.updatedAt) return "update";
  if (JSON.stringify(current.details) === JSON.stringify(incoming.details)) return "same";
  if (current.details === null) return "stale";
  if (incoming.details === null) return "update";
  return "conflict";
}

export function summarize(snapshot: Snapshot) {
  const invoices = new Map<string, { period: string; currency: string; count: number; minor: bigint }>();
  const worklogs = new Map<string, { period: string; connection: string; count: number; seconds: bigint }>();
  for (const invoice of snapshot.invoices) {
    const { period, currency } = invoice;
    const key = JSON.stringify([period, currency]);
    const total = invoices.get(key) ?? { period, currency, count: 0, minor: 0n };
    total.count++;
    total.minor += BigInt(invoice.minor);
    invoices.set(key, total);
  }
  for (const worklog of snapshot.worklogs) {
    if (worklog.details === null) continue;
    const { connection } = worklog;
    const period = worklog.details.day.slice(0, 7);
    const key = JSON.stringify([period, connection]);
    const total = worklogs.get(key) ?? { period, connection, count: 0, seconds: 0n };
    total.count++;
    total.seconds += BigInt(worklog.details.seconds);
    worklogs.set(key, total);
  }
  return {
    invoices: [...invoices.values()].map(total => ({ ...total, minor: total.minor.toString() })),
    worklogs: [...worklogs.values()].map(total => ({ ...total, seconds: total.seconds.toString() })),
  };
}
