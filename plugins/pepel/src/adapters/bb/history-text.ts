/**
 * The recorded history as text: hot episodes overlapping a time window, with an
 * optional summary of the window, and the parsing of the window the user or an
 * agent names. The agent tool and the CLI both print it.
 */
import { formatWhen, describeEpisode, describeWindow, parseWhen, summarizeWindow } from "../../../lib/report";
import type { Episode } from "../../../lib/episodes";
import type { EpisodeView } from "../../../lib/schemas";
import type { createStore } from "../../../lib/store";
import { type ThreadDirectory, idsToResolve, named } from "../../../lib/threads";

export const WHEN_HELP =
  "`90m`, `3h`, `2d`, `1w` back from now; `15:00` for the most recent 15:00 (server-local); or an ISO date/time";

export function createHistoryText(args: {
  store: ReturnType<typeof createStore>;
  directory: ThreadDirectory;
  viewEpisodes: (episodes: Episode[], limit: number) => Promise<EpisodeView[]>;
}) {
  const { store, directory, viewEpisodes } = args;

  /** Episodes overlapping [from, to] plus, optionally, what the window looked like. */
  async function historyText(options: {
    from: number;
    to: number;
    limit: number;
    culprits: number;
    summary: boolean;
  }): Promise<string> {
    const { from, to, limit, culprits, summary } = options;
    const lines = [`Hotspot history ${formatWhen(from)} → ${formatWhen(to)} (server-local time)`];
    if (summary) {
      const window = summarizeWindow(store.samples(from, to));
      const known = await directory.resolve(idsToResolve(window.threads, 5));
      lines.push("", "Window:", ...describeWindow(window, named(window.threads, known, 5)));
    }
    const episodes = await viewEpisodes(store.episodes(from, to, limit), culprits);
    lines.push("", episodes.length === 0 ? "No hot episodes in this window." : `Hot episodes, newest first (max ${limit}):`);
    for (const episode of episodes) lines.push(...describeEpisode(episode, culprits));
    return lines.join("\n");
  }

  return historyText;
}

export function resolveWindow(since: string, until: string | undefined, now: number) {
  const from = parseWhen(since, now);
  const to = until === undefined ? now : parseWhen(until, now);
  if (from === null) return { error: `Cannot read time "${since}". Use ${WHEN_HELP}.` };
  if (to === null) return { error: `Cannot read time "${until}". Use ${WHEN_HELP}.` };
  if (from >= to) return { error: `"since" (${formatWhen(from)}) must be before "until" (${formatWhen(to)}).` };
  return { from, to };
}
