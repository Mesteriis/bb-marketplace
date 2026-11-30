import { ProtocolError } from "../wire/frames.ts";
import { parseWindowResponse } from "../wire/extension-protocol.ts";
import { checkDocumentAgainstFile, type ViewerBlock, type ViewerDocument } from "./viewer-document.ts";
import type { Size } from "../size.ts";

export const VIEWER_CACHE_WINDOWS = 4;
export type WindowCache = Map<string, ViewerBlock[]>;

export function findCachedWindow(cache: WindowCache, from: number, count: number) {
  const key = `${from}:${count}`;
  const blocks = cache.get(key);
  if (blocks) {
    cache.delete(key);
    cache.set(key, blocks);
  }
  return blocks;
}

export function rememberWindow(cache: WindowCache, from: number, count: number, blocks: ViewerBlock[]) {
  const key = `${from}:${count}`;
  cache.delete(key);
  cache.set(key, blocks);
  if (cache.size > VIEWER_CACHE_WINDOWS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

export class ViewerSession {
  private readonly cache: WindowCache = new Map();
  private readonly docId: string;
  private total: number | undefined;
  private totalLines: number | undefined;

  constructor(initial: ViewerDocument, private readonly fileSize: Size) {
    checkDocumentAgainstFile(initial.blocks, fileSize);
    this.docId = initial.docId;
    this.total = initial.total;
    this.totalLines = initial.totalLines;
  }

  async window(from: number, count: number, fetch: (params: { docId: string; from: number; count: number }) => Promise<unknown>) {
    let blocks = findCachedWindow(this.cache, from, count);
    if (!blocks) {
      const params = { docId: this.docId, from, count };
      const result = await fetch(params);
      const response = parseWindowResponse(params, this.total, { type: "response", id: 1, result });
      if ("error" in response) throw new Error("Viewer window failed");
      ({ blocks } = response.result);
      checkDocumentAgainstFile(blocks, this.fileSize);
      this.total ??= response.result.total;
      const { totalLines } = response.result;
      if (totalLines !== undefined && this.totalLines !== undefined && totalLines !== this.totalLines) {
        throw new ProtocolError("Window line total changed");
      }
      this.totalLines ??= totalLines;
      rememberWindow(this.cache, from, count, blocks);
    }
    return {
      from, window: blocks,
      ...(this.total === undefined ? {} : { total: this.total }),
      ...(this.totalLines === undefined ? {} : { totalLines: this.totalLines }),
    };
  }
}

export function viewerText(blocks: readonly ViewerBlock[]): string {
  return blocks.map((block) => {
    switch (block.kind) {
      case "text": return block.lines.join("\n");
      case "hex": return [`Hex @ ${block.offset}: ${Array.from(atob(block.bytes), (byte) =>
        byte.charCodeAt(0).toString(16).padStart(2, "0")).join(" ")}`,
      ...block.labels.map((label) => `${label.offset}+${label.length}: ${label.text}`)].join("\n");
      case "table": return [block.columns, ...block.rows].map((row) => row.join("\t")).join("\n");
      case "tree": return block.nodes.map(({ depth, label }) => "  ".repeat(Math.min(depth, 32)) + label).join("\n");
      case "fields": return block.pairs.map(({ name, value }) => `${name}: ${value}`).join("\n");
      case "message": return block.text;
    }
  }).join("\n");
}
