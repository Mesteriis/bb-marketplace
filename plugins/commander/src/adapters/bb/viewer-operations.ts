import { randomUUID } from "node:crypto";
import { estimateRead } from "../../core/compare.ts";
import { CommanderError, isCommanderError } from "../../core/errors.ts";
import { ViewerDocument } from "../../core/extension/viewer-document.ts";
import { matchViewers, VIEWER_HEAD_BYTES } from "../../core/extension/viewer-match.ts";
import { ViewerSession } from "../../core/extension/viewer-session.ts";
import { displayPath } from "../../core/path.ts";
import { entryFingerprint, type ResourceRef } from "../../core/model.ts";
import { BUILTIN_VIEWER, entryName, extensionViewerKey, mimeFor } from "../../core/preview.ts";
import { ProtocolError } from "../../core/wire/frames.ts";
import { matches } from "../../core/proof.ts";
import type { FileProvider } from "../../core/provider.ts";
import type { HostServe } from "./extension-host.ts";
import { extensionFailed } from "./extension-process.ts";
import type { ExtensionStore } from "./extension-store.ts";

export const VIEWER_IDLE_MS = 60_000;
export const MAX_VIEWER_SESSIONS = 32;

type Document = {
  session: ViewerSession;
  dispose(): Promise<void>;
  cancelIdle?: () => void;
  queue: Promise<void>;
  fetch(params: { docId: string; from: number; count: number }, signal: AbortSignal): Promise<unknown>;
  checkRead(): Promise<void>;
  checkVersion(): void;
};

export function createViewerOperations(store: ExtensionStore) {
  const documents = new Map<string, Document>();
  const lifetime = new AbortController();
  const opening = new Set<Promise<unknown>>();

  async function closeViewer(docId: string) {
    const document = documents.get(docId);
    if (!document) return;
    documents.delete(docId);
    document.cancelIdle?.();
    await document.queue;
    await document.dispose();
  }

  function keepAlive(docId: string, document: Document) {
    document.cancelIdle?.();
    const timer = setTimeout(() => { void closeViewer(docId); }, VIEWER_IDLE_MS);
    timer.unref();
    document.cancelIdle = () => clearTimeout(timer);
  }

  async function openDocument(
    input: ResourceRef & { viewerId?: string | undefined },
    provider: FileProvider,
    checkRead: () => Promise<void>,
    signal: AbortSignal,
  ) {
    signal = AbortSignal.any([signal, lifetime.signal]);
    signal.throwIfAborted();
    const last = input.path.segments.at(-1);
    const name = entryName(input.path) || (last ? displayPath({ segments: [last] }).slice(1) : "");
    const installed = store.list().filter((item) => item.active);
    const contributions = installed.flatMap((item) => item.state === "enabled"
      ? (item.manifest.contributes.viewers ?? []).map((viewer) => ({ extensionId: item.id, viewer })) : []);
    if ((!input.viewerId || input.viewerId === BUILTIN_VIEWER) && !contributions.length) return { kind: "builtin" as const, size: "0", choices: [] };
    const current = input.viewerId && installed.find((item) => input.viewerId?.startsWith(item.id + "/"));
    if (current && current.state !== "enabled") throw extensionFailed(current.state);
    if (input.viewerId && store.recoveryStatus().status !== "ready") throw extensionFailed("store_busy");
    const entry = await provider.stat(input.path, signal);
    if (!entry) throw new CommanderError("not_found", "File not found");
    if (entry.kind !== "file") throw new CommanderError("unsupported", "Only regular files can be viewed");
    const version = entryFingerprint(entry);
    const byteBudget = estimateRead([entry]);
    const read = async (offset: bigint, length: number, readSignal: AbortSignal) => {
      await checkRead();
      readSignal.throwIfAborted();
      if (offset + BigInt(length) > byteBudget) throw new CommanderError("invalid_path", "Read exceeds file size");
      const bytes = await provider.read(input.path, offset, length, version, readSignal);
      const after = await provider.stat(input.path, readSignal);
      await checkRead();
      readSignal.throwIfAborted();
      if (!after || after.kind !== "file" || !matches(entryFingerprint(after), version)) {
        throw new CommanderError("changed_since_plan", "File changed while it was viewed");
      }
      if (bytes.length > length) throw new CommanderError("internal", "Provider returned excess bytes");
      return bytes;
    };
    const length = Number(byteBudget < BigInt(VIEWER_HEAD_BYTES) ? byteBudget : BigInt(VIEWER_HEAD_BYTES));
    const head = length && contributions.length ? await read(0n, length, signal) : new Uint8Array();
    const mime = mimeFor(head);
    const choices = matchViewers({ name, size: Number(byteBudget), head, ...(mime ? { mime } : {}) }, contributions)
      .map((choice) => ({ ...choice, key: extensionViewerKey(choice), version: installed.find((item) => item.id === choice.extensionId)!.version }));
    const info = { choices, size: entry.size };
    if (input.viewerId === BUILTIN_VIEWER) return { kind: "builtin" as const, ...info };
    const selected = input.viewerId ? choices.find(({ key }) => key === input.viewerId) : choices[0];
    if (!selected) {
      if (input.viewerId) throw extensionFailed("disabled");
      return { kind: "builtin" as const, ...info };
    }
    await checkRead();
    signal.throwIfAborted();
    const live = store.active(selected.extensionId);
    if (live?.version !== selected.version) throw extensionFailed("store_busy");
    const docId = randomUUID();
    const serve: HostServe = {
      fileHandle: docId,
      read: ({ offset, length }, readSignal) => read(BigInt(offset), length, readSignal),
    };
    let extensionDocId: string | undefined;
    let lease: ReturnType<ExtensionStore["acquire"]> | undefined;
    async function dispose() {
      try {
        if (extensionDocId && !lifetime.signal.aborted) {
          await lease?.call("viewer.close", { docId: extensionDocId }, AbortSignal.timeout(2_000));
        }
      } catch {
        // A failed or disabled process may have already discarded its document.
      } finally {
        await lease?.release();
      }
    }
    try {
      const held = lease = store.acquire(selected.extensionId);
      const result = await held.call("viewer.open", {
        file: { fileHandle: docId, name, size: entry.size, endpoint: input.endpoint, ...(mime ? { mime } : {}) },
        viewerId: selected.viewerId,
      }, signal, { serve });
      const initial = ViewerDocument.parse(result);
      extensionDocId = initial.docId;
      signal.throwIfAborted();
      const session = new ViewerSession(initial, entry.size);
      const document: Document = {
        session, dispose, queue: Promise.resolve(), checkRead,
        checkVersion() {
          const version = store.list().find((item) => item.id === selected.extensionId && item.version === selected.version);
          if (!version) throw extensionFailed("disabled");
          if (version.state !== "enabled") throw extensionFailed(version.state);
        },
        fetch: (params, windowSignal) => held.call("viewer.window", params, windowSignal, { serve }),
      };
      documents.set(docId, document);
      keepAlive(docId, document);
      return { kind: "extension" as const, docId, total: initial.total, window: initial.blocks, selected, ...info };
    } catch (error) {
      await dispose();
      const failure = error instanceof RangeError ? extensionFailed("protocol_error") : error;
      if (!input.viewerId && isCommanderError(failure) && failure.code === "extension_failed") {
        return { kind: "failure" as const, selected, error: failure.toShape(), ...info };
      }
      throw failure;
    }
  }

  function openViewer(...args: Parameters<typeof openDocument>) {
    if (documents.size + opening.size >= MAX_VIEWER_SESSIONS) throw extensionFailed("store_busy");
    const work = openDocument(...args);
    opening.add(work);
    const done = () => opening.delete(work);
    void work.then(done, done);
    return work;
  }

  async function viewerWindow(docId: string, from: number, count: number, signal: AbortSignal) {
    const document = documents.get(docId);
    if (!document) throw new CommanderError("not_found", "Viewer document expired");
    document.cancelIdle?.();
    const work = document.queue.then(async () => {
      if (!documents.has(docId)) throw new CommanderError("not_found", "Viewer document expired");
      signal.throwIfAborted();
      await document.checkRead();
      document.checkVersion();
      try {
        return await document.session.window(from, count, (params) =>
          document.fetch(params, AbortSignal.any([signal, lifetime.signal])));
      } catch (error) {
        if (error instanceof RangeError || error instanceof ProtocolError) {
          throw extensionFailed("protocol_error");
        }
        throw error;
      }
    });
    document.queue = work.then(() => {}, () => {});
    try {
      return await work;
    } finally {
      if (documents.has(docId)) keepAlive(docId, document);
    }
  }

  async function shutdown() {
    lifetime.abort();
    await Promise.allSettled(opening);
    await Promise.all([...documents.keys()].map(closeViewer));
  }

  return { openViewer, viewerWindow, closeViewer, shutdown, list: () => store.list() };
}
