import type { Territory } from "../../core/spain-tax/clients.ts";
import type { JiraConnection, RecordInput, RegistryRecord, Rate, rateAt, Settlement, settlementForContract, updateInput } from "../../core/registry/model.ts";
import type { JiraIssue, Target, timeSchemas } from "../../core/time/contract.ts";
import type { meetingSchemas } from "../../core/meetings/contract.ts";

type TimeSchemas = typeof timeSchemas;
type TimeMethod = keyof TimeSchemas;
type TimeInput<K extends TimeMethod> = TimeSchemas[K]["input"]["_input"];
type TimeOutput<K extends TimeMethod> = TimeSchemas[K]["output"]["_output"];

export type TimeOperations = {
  [K in TimeMethod as K extends `time.${infer N}` ? N : never]:
    (input: TimeInput<K>) => Promise<TimeOutput<K>>;
};

type MeetingSchemas = typeof meetingSchemas;
/** The meeting queue and its bindings, skips and per-project meeting tasks (`time.meeting*`). */
export type MeetingOperations = {
  [K in keyof MeetingSchemas as K extends `time.${infer N}` ? N : never]:
    (input: MeetingSchemas[K]["input"]["_input"]) => Promise<MeetingSchemas[K]["output"]["_output"]>;
};

export type RegistryOperations = {
  add: (input: RecordInput) => Promise<RegistryRecord>;
  update?: (input: typeof updateInput["_output"], expected: typeof updateInput["_output"]) => Promise<RegistryRecord>;
  closeRate: (input: { id: string; endsBefore: string }) => Promise<RegistryRecord>;
  rateOn?: (input: typeof rateAt["_output"]) => Promise<Rate | null>;
  settlementForContract?: (input: typeof settlementForContract["_output"]) => Promise<Settlement | null>;
  setSettlement?: (input: Settlement) => Promise<Settlement>;
  file: (input: { id: string }) => Promise<{ contentBase64: string }>;
  /** «Реквизиты для договора и оплаты» of a business or a client as a file. */
  exportCard?: (input: { kind: "business" | "client"; id: string; language: "ru" | "en" | "es"; format: "pdf" | "docx" }) =>
    Promise<{ name: string; contentType: string; contentBase64: string }>;
  /** A Spanish business client's territory outside IVA (the owner's mark) and the address's hint; absent without the tax right. */
  territory?: (input: { clientId: string }) => Promise<{ territory: Territory | null; hint: string | null }>;
  setTerritory?: (input: { clientId: string; territory: Territory | null }) => Promise<{ changed: boolean }>;
  /** A business's accounts in «Банковские счета» to link to its card (masked). */
  cardAccounts?: (input: { businessId: string }) => Promise<{ items: { id: string; label: string; currency: string }[]; linked?: { id: string; label: string }[] }>;
};

export type JiraConnectionStatus = { state: string; label: string };
export type JiraConnectionItem = { connection: JiraConnection; status: JiraConnectionStatus };
export type JiraCheck = { status: JiraConnectionStatus; account: string | null; projects: { key: string; available: boolean }[] };
/** A client's Jira connections. The API key is write-only: nothing here returns it. */
export type JiraOperations = {
  list(clientId: string): Promise<JiraConnectionItem[]>;
  /** `warning` when the record was saved but the key could not be stored. */
  save?(input: { connection: JiraConnection; expected?: JiraConnection; apiToken?: string }): Promise<JiraConnectionItem & { warning?: string }>;
  disable?(id: string, expected: JiraConnection): Promise<JiraConnectionItem>;
  check(id: string): Promise<JiraCheck>;
  /** Projects visible to the connection's account; requires the time scope. */
  projects?(clientId: string, instance: string): Promise<{ key: string; name: string }[]>;
};
export type JiraNotice = {
  clientId: string; clientName: string; instance: string; kind: "disconnected" | "failing" | "unchecked"; reason: string;
};

export type WorkIssue = { code?: string; message?: string };
export type Calendar = TimeOutput<"time.calendar">;
export type TaskChoice = { contractIds?: string[]; id: string; projectId: string; label: string; jira: JiraIssue | null };
export type MeetingChoice = { id: string; title: string; startedAt?: string };
export type WorkScreensProps = {
  screen: "clients" | "contracts" | "time";
  /** Set false when the workspace shell already renders the screen heading. */
  showHeading?: boolean;
  registry: {
    records: readonly RegistryRecord[];
    loading?: boolean;
    error?: WorkIssue;
    canEdit: boolean;
    canAccessSignedFiles: boolean;
    operations: RegistryOperations;
    jira?: JiraOperations;
  };
  time: {
    operations: TimeOperations;
    /** Absent without the time scope or in hosts without the meeting queue. */
    meetingQueue?: MeetingOperations;
    resolveTargets?: (taskId: string, startedAt?: string) => Promise<Target[]>;
    draftTaskIds?: readonly string[];
    tasks: readonly TaskChoice[];
    meetings: readonly MeetingChoice[];
    canEdit: boolean;
    jiraUnavailable?: boolean;
    jiraNotices?: readonly JiraNotice[];
    runningTimer?: { id: string; startedAt: string };
  };
};
