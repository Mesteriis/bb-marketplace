/**
 * What each plugin's server handlers cost, from `bb plugin list --json`.
 * BB counts since its server started, so growth between two snapshots is
 * the only "recent" figure there is.
 */
import { z } from "zod";

const pluginListSchema = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullish(),
      status: z.string(),
      handlerStats: z
        .object({ count: z.number(), totalMs: z.number(), maxMs: z.number(), errorCount: z.number() })
        .nullish(),
    }),
  ),
});

export interface PluginUsage {
  id: string;
  name: string;
  status: string;
  /** Handler calls since BB's server started. */
  count: number;
  /** Time callers waited for those calls, in ms. Not processor time. */
  totalMs: number;
  maxMs: number;
  errorCount: number;
}

export interface PluginRow extends PluginUsage {
  averageMs: number;
  /** Growth since the previous snapshot; null when there is none to compare with. */
  delta: { count: number; totalMs: number; errorCount: number } | null;
}

/** The plugins in BB's own list, or null when `value` is not that list. */
export function parsePluginList(value: unknown): PluginUsage[] | null {
  const parsed = pluginListSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.plugins.map((plugin) => ({
    id: plugin.id,
    name: plugin.name ?? plugin.id,
    status: plugin.status,
    count: plugin.handlerStats?.count ?? 0,
    totalMs: plugin.handlerStats?.totalMs ?? 0,
    maxMs: plugin.handlerStats?.maxMs ?? 0,
    errorCount: plugin.handlerStats?.errorCount ?? 0,
  }));
}

/**
 * Plugins that handled at least one call, most waited-for first, each with
 * its growth since `before`. A counter that went down means the plugin or
 * the server restarted in between, so no growth is claimed for it.
 */
export function pluginRows(now: readonly PluginUsage[], before: readonly PluginUsage[] | null): PluginRow[] {
  const previous = new Map((before ?? []).map((plugin) => [plugin.id, plugin]));
  return now
    .filter((plugin) => plugin.count > 0)
    .map((plugin) => {
      const old = previous.get(plugin.id);
      const comparable =
        old !== undefined && plugin.count >= old.count && plugin.totalMs >= old.totalMs && plugin.errorCount >= old.errorCount;
      return {
        ...plugin,
        averageMs: plugin.totalMs / plugin.count,
        delta: comparable
          ? { count: plugin.count - old.count, totalMs: plugin.totalMs - old.totalMs, errorCount: plugin.errorCount - old.errorCount }
          : null,
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs);
}
