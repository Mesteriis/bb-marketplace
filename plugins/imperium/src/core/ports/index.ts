// Публичный вход модуля ports (C-PORTS-1, версия 1.4): типы; схемы; чистые тотальные функции значений (`adapterError`, `threadStatusFromHost`). Зависит от domain и zod.
export { ADAPTER_ERROR_CODES, ADAPTER_ERROR_REASONS, AdapterErrorSchema, adapterError } from "./errors.ts";
export type {
  AbortSignalLike, AdapterError, AdapterErrorCode, AdapterErrorExtras, AdapterErrorReason, AdapterResult, CallOptions,
} from "./errors.ts";
export {
  ImperiumMetadataFromHostSchema, ImperiumMetadataSchema, ImperiumThreadMetadataSchema, SpawnMetadataSchema, THREAD_STATUSES, ThreadEnvironmentSchema, ThreadEventSchema, ThreadSnapshotSchema,
  ThreadStatusSchema, threadStatusFromHost,
} from "./threads.ts";
export type {
  ImperiumMainMetadata, ImperiumMetadata, ImperiumThreadMetadata, QueuedMessage, SendToThreadResult, SpawnMainRequest, SpawnRequest, SpawnThreadRequest, StopThreadRequest, ThreadEnvironment,
  ThreadEvent, ThreadEventsPage, ThreadEventsRequest, ThreadListFilter, ThreadSnapshot, ThreadStatus, ThreadsPort,
} from "./threads.ts";
export { CAPABILITY_DETAIL_CODES, CapabilityRowSchema } from "./capability-row.ts";
export type { CapabilityRow } from "./capability-row.ts";
export type { ClockPort } from "./clock.ts";
export type { ProjectSummary, ProjectsPort } from "./projects.ts";
export type { HostSummary, HostsPort } from "./hosts.ts";
export type { ProviderSummary, ProvidersPort } from "./providers.ts";
export type { SkillFiles, SkillSummary, SkillsPort } from "./skills.ts";
export type { McpRuntimePort, McpServerOffer } from "./mcp-runtime.ts";
export type { SecretsPort } from "./credential-store.ts";
export type { ArtifactDirPort } from "./artifact-dir.ts";
export type { HttpAuthMode, HttpIngressPort, HttpIngressRequest, HttpIngressResponse } from "./http-ingress.ts";
export type { AgentToolDefinition, AgentToolsPort } from "./agent-tools.ts";
export type { CliCommandDefinition, CliPort } from "./cli.ts";
export { HOST_EVENT_NAMES } from "./events.ts";
export type { EventsPort, HostEvent, HostEventName } from "./events.ts";
export type { FederationOut, NodeEnvelope } from "./federation-out.ts";
export type { BuildAnswer, CodeGraphBuilder, FileEdge, ProjectSource } from "./code-graph.ts";
