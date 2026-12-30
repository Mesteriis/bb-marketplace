import type { AdapterResult } from "./errors.ts";

export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly run: (input: unknown) => Promise<unknown>;
}

export interface AgentToolsPort {
  registerTool(tool: AgentToolDefinition): AdapterResult<{ readonly dispose: () => void }>;
}
