import { isSafeInternalHref } from "./external";

export type ExternalToast = {
  id: string;
  title: string;
  body: string;
  tag: string;
  /** Validated internal route, or null when the record carries none. */
  href: string | null;
  /** For the fallback route when there is no href (see itemOpenRoute). */
  source: "external";
  targetKind: string;
  targetId: string;
};

const SHOWN_IDS_LIMIT = 500;
const shownIds = new Set<string>();

/** Open an internal plugin route; anything else is ignored. */
export function openInternalHref(href: string | null | undefined): void {
  if (typeof window === "undefined" || !isSafeInternalHref(href)) return;
  try {
    window.location.assign(href);
  } catch {
    window.location.href = href;
  }
}

export function resetExternalToastDedupe(): void {
  shownIds.clear();
}

export function externalToastTag(id: string): string {
  return `bb-notifications-pro:external:${id}`;
}

/**
 * Decide whether a realtime "notifications" event raises a desktop toast for
 * an item recorded by another plugin. The server already drops repeated ids;
 * the local set also covers several mounted engines receiving one event.
 * A switched-off toast does not consume the id.
 */
export function externalToastFor(
  event: unknown,
  options: { osEnabled: boolean; sourceEnabled: boolean },
): ExternalToast | null {
  if (!event || typeof event !== "object") return null;
  const payload = event as { type?: unknown; item?: unknown };
  if (payload.type !== "recorded") return null;
  const item = payload.item as
    | {
        id?: unknown;
        source?: unknown;
        title?: unknown;
        body?: unknown;
        href?: unknown;
        targetKind?: unknown;
        targetId?: unknown;
      }
    | null
    | undefined;
  if (!item || item.source !== "external") return null;
  if (typeof item.id !== "string" || item.id.length === 0) return null;
  if (typeof item.title !== "string" || item.title.length === 0) return null;
  if (!options.osEnabled || !options.sourceEnabled) return null;
  if (shownIds.has(item.id)) return null;
  shownIds.add(item.id);
  if (shownIds.size > SHOWN_IDS_LIMIT) {
    const oldest = shownIds.values().next().value;
    if (oldest !== undefined) shownIds.delete(oldest);
  }
  return {
    id: item.id,
    title: item.title,
    body: typeof item.body === "string" ? item.body : "",
    tag: externalToastTag(item.id),
    href: isSafeInternalHref(item.href) ? item.href : null,
    source: "external",
    targetKind: typeof item.targetKind === "string" ? item.targetKind : "task",
    targetId: typeof item.targetId === "string" ? item.targetId : "",
  };
}
