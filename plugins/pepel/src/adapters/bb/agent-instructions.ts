/**
 * Creates the callback that adds Pepel's section to each thread's
 * instructions. It does no IO: the setting lives in a memory copy kept fresh
 * by the caller, and the parent lookup is the in-memory directory.
 */
import { agentInstructions } from "../../core/agent-instructions";

export interface AgentInstructionsDeps {
  /** Whether the `agentInstructions` setting is on, read from memory. */
  enabled(): boolean;
  parentOf(threadId: string): string | null | undefined;
}

export function createAgentInstructions(deps: AgentInstructionsDeps): (threadId: string) => string | null {
  return (threadId) => {
    try {
      if (!deps.enabled()) return null;
      return agentInstructions({ subthread: typeof deps.parentOf(threadId) === "string" });
    } catch {
      return null;
    }
  };
}
