import { sha256Hex } from "./sha256.ts";

export function transitionContentHash(taskId: string, issueKey: string, transitionId: string, toName: string): string {
  return sha256Hex(JSON.stringify({ taskId, issueKey, transitionId, toName }));
}
