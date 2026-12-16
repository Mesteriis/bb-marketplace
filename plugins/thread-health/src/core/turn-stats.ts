import type { ContextUsage, ThreadEventLite, TurnStat } from "./types.ts";

const MAX_TURNS = 3;

interface OpenTurn {
  startedAt: number;
  streamDrops: number;
  firstItemAt: number | null;
}

function closeTurn(open: OpenTurn, status: TurnStat["status"]): TurnStat {
  return {
    status,
    streamDrops: open.streamDrops,
    firstItemDelayMs: open.firstItemAt === null ? null : open.firstItemAt - open.startedAt,
  };
}

export function buildTurnStats(events: ThreadEventLite[]): { turns: TurnStat[]; context: ContextUsage | null } {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const turns: TurnStat[] = [];
  let open: OpenTurn | null = null;
  let usage: { usedTokens: number; windowTokens: number } | null = null;
  let turnsSinceCompaction: number | null = null;

  for (const event of ordered) {
    switch (event.type) {
      case "turn/started":
        if (open) turns.push(closeTurn(open, "running"));
        open = { startedAt: event.createdAt, streamDrops: 0, firstItemAt: null };
        if (turnsSinceCompaction !== null) turnsSinceCompaction += 1;
        break;
      case "provider/error":
        if (open && event.errorCategory === "stream-disconnected") open.streamDrops += 1;
        break;
      case "item/started":
        if (open && open.firstItemAt === null) open.firstItemAt = event.createdAt;
        break;
      case "turn/completed":
        if (open) {
          turns.push(closeTurn(open, event.turnStatus ?? "completed"));
          open = null;
        }
        break;
      case "thread/compacted":
        turnsSinceCompaction = 0;
        // The usage reported before a compaction no longer describes the thread.
        usage = null;
        break;
      case "thread/contextWindowUsage/updated":
        if (event.usedTokens !== undefined && event.windowTokens !== undefined) {
          usage = { usedTokens: event.usedTokens, windowTokens: event.windowTokens };
        }
        break;
      default:
        break;
    }
  }
  if (open) turns.push(closeTurn(open, "running"));

  const context =
    usage && usage.windowTokens > 0 ? { ...usage, turnsSinceCompaction } : null;
  return { turns: turns.slice(-MAX_TURNS), context };
}
