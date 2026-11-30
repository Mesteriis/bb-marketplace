import type { ViewerContribution } from "./manifest.ts";

export const VIEWER_HEAD_BYTES = 64;

export interface ViewerChoice {
  extensionId: string;
  viewerId: string;
  title: string;
  priority: number;
}

function matchesSignature(head: Uint8Array, signature: string): boolean {
  const length = signature.length / 2;
  if (length > Math.min(head.length, VIEWER_HEAD_BYTES)) return false;
  for (let index = 0; index < length; index++) {
    if (head[index] !== Number.parseInt(signature.slice(index * 2, index * 2 + 2), 16)) return false;
  }
  return true;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mimeType(value: string): string {
  return value.split(";", 1)[0].trim().toLowerCase();
}

export function matchViewers(
  file: { name: string; size: number; head: Uint8Array; mime?: string },
  contributions: readonly { extensionId: string; viewer: ViewerContribution }[],
): ViewerChoice[] {
  const name = file.name.toLowerCase();
  const mime = file.mime === undefined ? undefined : mimeType(file.mime);
  const choices: ViewerChoice[] = [];
  for (const { extensionId, viewer } of contributions) {
    if (viewer.maxBytes !== undefined && file.size > viewer.maxBytes) continue;
    const { extensions, signatures, mime: mimeTypes } = viewer.match;
    if (extensions?.some((suffix) => name.endsWith(`.${suffix}`))
      || (mime !== undefined && mimeTypes?.some((candidate) => mimeType(candidate) === mime))
      || signatures?.some((signature) => matchesSignature(file.head, signature))) {
      choices.push({ extensionId, viewerId: viewer.id, title: viewer.title, priority: viewer.priority });
    }
  }
  return choices.sort((a, b) => b.priority - a.priority
    || compareIds(a.extensionId, b.extensionId)
    || compareIds(a.viewerId, b.viewerId));
}
