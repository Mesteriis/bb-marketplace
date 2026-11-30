import type { z } from "zod";
import type { ViewerBlock } from "../../../src/core/extension/viewer-document.ts";
import type { ExtMethods } from "../../../src/core/wire/extension-protocol.ts";
import type { TlsLeafEvidence } from "./tls.ts";
import { runStdio } from "./stdio.ts";

export { tlsLeafEvidence, type TlsLeafEvidence } from "./tls.ts";
export type { ViewerBlock, ViewerDocument } from "../../../src/core/extension/viewer-document.ts";
export type { Entry, Fingerprint } from "../../../src/core/model.ts";
export type { NameSegment, ResourcePath } from "../../../src/core/path.ts";
export type { Size } from "../../../src/core/size.ts";

export interface FileHandle {
  readonly name: string;
  readonly size: string;
  readonly endpoint: string;
  readonly mime?: string;
  readonly signal: AbortSignal;
  read(offset: number | bigint | string, length: number): Promise<Uint8Array>;
}

export interface ViewerDoc {
  /** Prefix, or the entire document when window is omitted. */
  blocks: readonly ViewerBlock[];
  /** Total blocks, when known. */
  total?: number;
  /** Total source lines, when known for a text viewer. */
  totalLines?: number;
  /** The handle is scoped to this window request, including its cancellation signal. */
  window?(from: number, count: number, file: FileHandle): Promise<readonly ViewerBlock[]>;
}

export interface ViewerImpl {
  open(file: FileHandle): Promise<ViewerDoc>;
}

type ProviderMethod = Extract<keyof typeof ExtMethods, `provider.${string}`>;
type Params<M extends ProviderMethod> = z.output<(typeof ExtMethods)[M]["request"]>["params"];
type Result<M extends ProviderMethod> = z.output<(typeof ExtMethods)[M]["result"]>;
type ProviderParams<M extends ProviderMethod> = Omit<Params<M>, "provider"> & {
  provider: Readonly<Params<M>["provider"]> & {
    /** Host-granted bytes, valid until the current request finishes.
     * For address "none", request credentials without TLS evidence. */
    secret(evidence?: TlsLeafEvidence): Promise<Uint8Array>;
    /** Send this request’s TLS evidence from its live socket. For network profiles only. */
    confirmTls(socket: import("node:tls").TLSSocket): Promise<void>;
  };
};

export interface ProviderImpl {
  probe(params: ProviderParams<"provider.probe">, signal: AbortSignal): Promise<Result<"provider.probe">>;
  list(params: ProviderParams<"provider.list">, signal: AbortSignal): Promise<Result<"provider.list">>;
  stat(params: ProviderParams<"provider.stat">, signal: AbortSignal): Promise<Result<"provider.stat">>;
  read(params: ProviderParams<"provider.read">, signal: AbortSignal): Promise<Uint8Array>;
}

export interface ExtensionImplementation {
  viewers?: Record<string, ViewerImpl>;
  providers?: Record<string, ProviderImpl>;
}

export function defineExtension(implementation: ExtensionImplementation): void {
  runStdio(implementation);
}
