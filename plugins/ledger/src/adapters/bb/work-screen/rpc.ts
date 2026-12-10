import { z } from "zod";
import { recordKind, registryRecord, rate, rateAt, settlement, settlementForContract, updateInput } from "../../../core/registry/model.ts";
import { timeSchemas, type Target } from "../../../core/time/contract.ts";
import type { JiraOperations, MeetingOperations, RegistryOperations, TaskChoice, TimeOperations } from "../../../ui/work/types.ts";
import { meetingSchemas } from "../../../core/meetings/contract.ts";
import type { Territory } from "../../../core/spain-tax/clients.ts";
import { spainTaxRpcSchemas } from "../../../core/spain-tax/contract.ts";
import { jiraConnectionSchemas, jiraProjectSchemas } from "../jira/contract.ts";

export type WorkScreenRights = Readonly<{
  registry: boolean;
  registryEdit: boolean;
  signedFiles: boolean;
  time: boolean;
  timeEdit: boolean;
  /** «Налоги Испании» (the archive scope): a client's territory outside IVA. */
  taxes?: boolean;
}>;

type RegistryMethod = "registry.list" | "registry.add" | "registry.update" | "registry.closeRate" | "registry.file" | "registry.rateOn"
  | "registry.settlementForContract" | "registry.setSettlement" | "registry.cardExport";
type Method = RegistryMethod | "spainTax.clientTerritory" | "spainTax.setClientTerritory" | keyof typeof timeSchemas | keyof typeof meetingSchemas | keyof typeof jiraConnectionSchemas
  | keyof typeof jiraProjectSchemas;

/** Bound to the current authenticated session by the caller. Rejects on RPC refusal. */
export type WorkScreenRpc = (method: Method, input: object, signal: AbortSignal) => Promise<unknown>;
export type WorkTarget = { target: Target; label?: string };

export const registryPage = z.strictObject({
  items: z.array(registryRecord),
  next: z.number().int().positive().nullable(),
});
const fileResponse = z.strictObject({ contentBase64: z.base64() });

function forbidden() {
  return Object.assign(new Error("Недостаточно прав для этой операции Ledger."), { code: "forbidden" });
}

export function createWorkScreenOperations(
  rpc: WorkScreenRpc,
  rights: WorkScreenRights,
  currentSignal: () => AbortSignal,
  onRegistryChange?: () => void,
) {
  async function invoke<T>(method: Method, input: object, output: z.ZodType<T>, allowed: boolean) {
    const signal = currentSignal();
    signal.throwIfAborted();
    if (!allowed) throw forbidden();
    const response = await rpc(method, input, signal);
    signal.throwIfAborted();
    const result = output.safeParse(response);
    if (!result.success) throw new Error("Сервер Ledger вернул данные в неожиданном формате.");
    return result.data;
  }

  const registry: RegistryOperations = {
    async add(input) {
      const result = await invoke("registry.add", input, registryRecord,
        rights.registry && rights.registryEdit && (input.kind !== "signedFile" || rights.signedFiles));
      onRegistryChange?.();
      return result;
    },
    async update(input, expected) {
      const result = await invoke("registry.update", { record: input, expected }, updateInput, rights.registry && rights.registryEdit);
      if (result.kind !== input.kind || result.id !== input.id) {
        throw new Error("Сохранённая запись реестра не соответствует запросу.");
      }
      onRegistryChange?.();
      return result;
    },
    async exportCard(input) {
      return invoke("registry.cardExport", input, z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.base64() }), rights.registry);
    },
    async closeRate(input) {
      const result = await invoke("registry.closeRate", input, rate, rights.registry && rights.registryEdit);
      onRegistryChange?.();
      return result;
    },
    async rateOn(input) {
      const query = rateAt.parse(input);
      const selected = await invoke("registry.rateOn", query, rate.nullable(), rights.registry);
      if (selected && (selected.contractId !== query.contractId || selected.projectId !== query.projectId ||
          selected.startsOn === null || selected.startsOn > query.on || (selected.endsBefore && selected.endsBefore <= query.on))) {
        throw new Error("Ставка не соответствует выбранному договору, проекту или дате.");
      }
      return selected;
    },
    settlementForContract: input => invoke("registry.settlementForContract", settlementForContract.parse(input),
      settlement.nullable(), rights.registry),
    async setSettlement(input) {
      const request = settlement.parse(input);
      const saved = await invoke("registry.setSettlement", request, settlement, rights.registry && rights.registryEdit);
      if (saved.clientId !== request.clientId || saved.contractId !== request.contractId || saved.contour !== request.contour ||
        saved.currency !== request.currency || saved.accountId !== request.accountId) {
        throw new Error("Сохранённые настройки расчётов не соответствуют запросу.");
      }
      onRegistryChange?.();
      return saved;
    },
    file: input => invoke("registry.file", input, fileResponse, rights.registry && rights.signedFiles),
    ...(rights.taxes ? {
      async territory(input: { clientId: string }) {
        const { clientId, ...rest } = await invoke("spainTax.clientTerritory", input, spainTaxRpcSchemas["spainTax.clientTerritory"].output, true);
        if (clientId !== input.clientId) throw new Error("Сервер Ledger вернул территорию другого клиента.");
        return rest;
      },
      async setTerritory(input: { clientId: string; territory: Territory | null }) {
        const result = await invoke("spainTax.setClientTerritory", input, spainTaxRpcSchemas["spainTax.setClientTerritory"].output,
          rights.registry && rights.registryEdit);
        onRegistryChange?.();
        return result;
      },
    } : {}),
  };

  const asItem = (value: z.infer<typeof jiraConnectionSchemas["jira.connection.save"]["output"]>) => {
    if (value.connection.kind !== "jiraConnection") throw new Error("Сервер Ledger вернул запись другого вида.");
    return { connection: value.connection, status: value.status };
  };
  const registryWrite = rights.registry && rights.registryEdit;
  const jira: JiraOperations = {
    async list(clientId) {
      const { items } = await invoke("jira.connections", { clientId }, jiraConnectionSchemas["jira.connections"].output, rights.registry);
      return items.map(asItem);
    },
    async save(input) {
      const saved = await invoke("jira.connection.save", input, jiraConnectionSchemas["jira.connection.save"].output, registryWrite);
      return { ...asItem(saved), ...(saved.warning ? { warning: saved.warning } : {}) };
    },
    disable: async (id, expected) => asItem(await invoke("jira.connection.disable", { id, expected },
      jiraConnectionSchemas["jira.connection.disable"].output, registryWrite)),
    check: id => invoke("jira.connection.check", { id }, jiraConnectionSchemas["jira.connection.check"].output, rights.registry),
    ...(rights.time ? {
      projects: async (clientId: string, instance: string) => (await invoke("jira.projects", { clientId, instance },
        jiraProjectSchemas["jira.projects"].output, true)).projects,
    } : {}),
  };

  const timeWrite = rights.time && rights.timeEdit;
  const time: TimeOperations = {
    calendar: input => invoke("time.calendar", input, timeSchemas["time.calendar"].output, rights.time),
    manual: input => invoke("time.manual", input, timeSchemas["time.manual"].output, timeWrite),
    meeting: input => invoke("time.meeting", input, timeSchemas["time.meeting"].output, timeWrite),
    timerStart: input => invoke("time.timerStart", input, timeSchemas["time.timerStart"].output, timeWrite),
    timerStop: input => invoke("time.timerStop", input, timeSchemas["time.timerStop"].output, timeWrite),
    submit: input => invoke("time.submit", input, timeSchemas["time.submit"].output, timeWrite),
    recover: input => invoke("time.recover", input, timeSchemas["time.recover"].output, timeWrite),
    assign: input => invoke("time.assign", input, timeSchemas["time.assign"].output, timeWrite),
  };

  const m = meetingSchemas;
  const meetingQueue: MeetingOperations = {
    meetingQueue: input => invoke("time.meetingQueue", input, m["time.meetingQueue"].output, rights.time),
    meetingBind: input => invoke("time.meetingBind", input, m["time.meetingBind"].output, timeWrite),
    meetingUnbind: input => invoke("time.meetingUnbind", input, m["time.meetingUnbind"].output, timeWrite),
    meetingSkip: input => invoke("time.meetingSkip", input, m["time.meetingSkip"].output, timeWrite),
    meetingReinstate: input => invoke("time.meetingReinstate", input, m["time.meetingReinstate"].output, timeWrite),
    meetingTasks: input => invoke("time.meetingTasks", input, m["time.meetingTasks"].output, rights.time),
    meetingTaskAdd: input => invoke("time.meetingTaskAdd", input, m["time.meetingTaskAdd"].output, timeWrite),
    meetingTaskRemove: input => invoke("time.meetingTaskRemove", input, m["time.meetingTaskRemove"].output, timeWrite),
  };

  return {
    registry, time, jira, meetingQueue,
    list: (kind: z.infer<typeof recordKind>, after?: number) => invoke(
      "registry.list", { kind, ...(after === undefined ? {} : { after }), limit: 100 }, registryPage,
      rights.registry && (kind !== "signedFile" || rights.signedFiles),
    ),
  };
}

export async function loadRegistry(
  operations: ReturnType<typeof createWorkScreenOperations>,
  signedFiles: boolean,
  signal: AbortSignal,
) {
  // Settlements give the business contours that decide, as in Settings, whether the time zone field applies.
  const kinds = ["business", "client", "project", "contract", "contractVersion", "rate", "signedFile", "settlement"] as const;
  return loadRegistryKinds(operations.list, kinds.filter(kind => kind !== "signedFile" || signedFiles), signal);
}

export async function loadRegistryKinds(
  list: ReturnType<typeof createWorkScreenOperations>["list"],
  kinds: readonly z.infer<typeof recordKind>[],
  signal?: AbortSignal,
) {
  const pages = await Promise.all(kinds.map(async kind => {
    const records: z.infer<typeof registryRecord>[] = [];
    let after: number | undefined;
    do {
      signal?.throwIfAborted();
      const { items, next } = await list(kind, after);
      if (next !== null && next <= (after ?? 0)) throw new Error("Сервер Ledger вернул повторный курсор реестра.");
      if (items.some(item => item.kind !== kind)) throw new Error("Сервер Ledger вернул записи другого вида.");
      records.push(...items);
      after = next ?? undefined;
    } while (after !== undefined);
    return records;
  }));
  return pages.flat();
}

export function taskChoices(targets: readonly WorkTarget[]): TaskChoice[] {
  const groups = new Map<string, { task: TaskChoice; contracts: Set<string> }>();
  for (const { target, label } of targets) {
    const key = JSON.stringify([target.projectId, target.taskId]);
    const group = groups.get(key) ?? { task: {
      id: target.taskId, projectId: target.projectId, label: label ?? target.taskId, jira: target.jira,
    }, contracts: new Set<string>() };
    group.contracts.add(target.contractId);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ task, contracts }) =>
    contracts.size > 1 ? { ...task, contractIds: [...contracts] } : task);
}
