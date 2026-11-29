import type { ViewerContribution } from "./manifest.ts";

export interface ViewerChoice {
  extensionId: string;
  viewerId: string;
  title: string;
  priority: number;
}

function matchesSignature(head: Uint8Array, signature: string): boolean {
  const length = signature.length / 2;
  if (length > head.length) return false;
  for (let index = 0; index < length; index++) {
    if (head[index] !== Number.parseInt(signature.slice(index * 2, index * 2 + 2), 16)) return false;
  }
  return true;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A name without a dot can match by signature only. */
export function matchViewers(
  file: { name: string; size: number; head: Uint8Array; mime?: string },
  contributions: readonly { extensionId: string; viewer: ViewerContribution }[],
): ViewerChoice[] {
  const dot = file.name.lastIndexOf(".");
  const suffix = dot < 0 ? undefined : file.name.slice(dot + 1).toLowerCase();
  const { mime } = file;
  const choices: ViewerChoice[] = [];
  for (const { extensionId, viewer } of contributions) {
    if (viewer.maxBytes !== undefined && file.size > viewer.maxBytes) continue;
    const { extensions, signatures, mime: mimeTypes } = viewer.match;
    const matchesMetadata = suffix !== undefined
      && (extensions?.includes(suffix) || (mime !== undefined && mimeTypes?.includes(mime)));
    if (matchesMetadata || signatures?.some((signature) => matchesSignature(file.head, signature))) {
      choices.push({ extensionId, viewerId: viewer.id, title: viewer.title, priority: viewer.priority });
    }
  }
  return choices.sort((a, b) => b.priority - a.priority
    || compareIds(a.extensionId, b.extensionId)
    || compareIds(a.viewerId, b.viewerId));
}
