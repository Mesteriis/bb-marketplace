import type { RecordInput, RegistryRecord, Rate, rateAt, Settlement, settlementForContract, updateInput } from "../../core/registry/model.ts";
import type { JiraIssue, Target, timeSchemas } from "../../core/time/contract.ts";

type TimeSchemas = typeof timeSchemas;
type TimeMethod = keyof TimeSchemas;
type TimeInput<K extends TimeMethod> = TimeSchemas[K]["input"]["_input"];
type TimeOutput<K extends TimeMethod> = TimeSchemas[K]["output"]["_output"];

export type TimeOperations = {
  [K in TimeMethod as K extends `time.${infer N}` ? N : never]:
    (input: TimeInput<K>) => Promise<TimeOutput<K>>;
};

export type RegistryOperations = {
  add: (input: RecordInput) => Promise<RegistryRecord>;
  update?: (input: typeof updateInput["_output"], expected: typeof updateInput["_output"]) => Promise<RegistryRecord>;
  closeRate: (input: { id: string; endsBefore: string }) => Promise<RegistryRecord>;
  rateOn?: (input: typeof rateAt["_output"]) => Promise<Rate | null>;
  settlementForContract?: (input: typeof settlementForContract["_output"]) => Promise<Settlement | null>;
  setSettlement?: (input: Settlement) => Promise<Settlement>;
  file: (input: { id: string }) => Promise<{ contentBase64: string }>;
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
  };
  time: {
    operations: TimeOperations;
    resolveTargets?: (taskId: string, startedAt?: string) => Promise<Target[]>;
    draftTaskIds?: readonly string[];
    tasks: readonly TaskChoice[];
    meetings: readonly MeetingChoice[];
    canEdit: boolean;
    jiraUnavailable?: boolean;
    runningTimer?: { id: string; startedAt: string };
  };
};
