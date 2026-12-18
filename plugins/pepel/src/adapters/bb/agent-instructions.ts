/**
 * Registers the provider that adds Pepel's section to each thread's
 * instructions. It does no IO: the setting lives in a memory copy kept fresh
 * by the caller, and the parent lookup is the in-memory directory.
 */
import { agentInstructions } from "../../core/agent-instructions";

export interface AgentInstructionsDeps {
  contribute(provider: (ctx: { threadId: string; projectId: string }) => string | null): void;
  /** Whether the `agentInstructions` setting is on, read from memory. */
  enabled(): boolean;
  parentOf(threadId: string): string | null | undefined;
}

export function registerAgentInstructions(deps: AgentInstructionsDeps): void {
  deps.contribute((ctx) => {
    try {
      if (!deps.enabled()) return null;
      return agentInstructions({ subthread: typeof deps.parentOf(ctx.threadId) === "string" });
    } catch {
      return null;
    }
  });
}
