import { S3Client } from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import type { TlsPin } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import { createPinnedAgent, markNoReuse } from "./pinned-tls.ts";

/**
 * The S3 client of one connection (ADR 0003 §2): one pinned HTTPS agent, no retries (the queue decides about repeating),
 * no redirects, and a handler that sees every request and every answer. Shared by the provider and the profile probe.
 */
export interface S3Secret { secretAccessKey: string; sessionToken?: string }

/** Test seams: a held or failed request at the transport. Never set outside tests. */
export interface TransportHooks {
  /** Runs when a request is about to go out, before any byte is sent; may wait. Its first argument is the method and path. */
  beforeRequest?(request: { method: string; path: string; query: Record<string, string | string[] | null | undefined> }): Promise<void> | void;
  /** Runs when the answer arrived, before the SDK sees it; may throw to lose the answer. */
  afterResponse?(request: { method: string; path: string; query: Record<string, string | string[] | null | undefined> }): Promise<void> | void;
}

export interface S3Config {
  host: string;
  port: number;
  bucket: string;
  region: string;
  accessKeyId: string;
  tlsPin: TlsPin | null;
}

export interface S3Transport {
  client: S3Client;
  /** Requests started so far, counted when a request is about to go out. */
  requests(): number;
  /** The `Server` header of the latest answer: undefined before any, null when the server sent none. */
  server(): string | null | undefined;
  close(): void;
}

const REDIRECTS = new Set([300, 301, 302, 303, 305, 307, 308]);

type HandleRequest = Parameters<NodeHttpHandler["handle"]>[0];
type HandleOptions = Parameters<NodeHttpHandler["handle"]>[1];
type HandleResult = Awaited<ReturnType<NodeHttpHandler["handle"]>>;

class GuardedHandler extends NodeHttpHandler {
  requests = 0;
  lastServer: string | null | undefined = undefined;
  constructor(agent: ReturnType<typeof createPinnedAgent>, private readonly target: S3Config, private readonly hooks: TransportHooks) {
    super({ httpsAgent: agent, connectionTimeout: 15_000, requestTimeout: 120_000, socketTimeout: 120_000 });
  }

  override async handle(request: HandleRequest, options?: HandleOptions): Promise<HandleResult> {
    // A request for any other address would carry the credentials there: never sent.
    const bare = (host: string) => host.replace(/^\[|\]$/g, "").toLowerCase();
    if (bare(request.hostname) !== bare(this.target.host) || (request.port ?? 443) !== this.target.port || request.protocol !== "https:") {
      throw new CommanderError("connection_failed", "The request does not go to the profile's address", false);
    }
    if (options?.abortSignal?.aborted) throw new CommanderError("cancelled", "Cancelled");
    const about = { method: request.method, path: request.path, query: request.query };
    this.requests++;
    await this.hooks.beforeRequest?.(about);
    if (options?.abortSignal?.aborted) throw new CommanderError("cancelled", "Cancelled");
    const result = await super.handle(request, options);
    const header = result.response.headers["server"];
    this.lastServer = header === undefined ? null : header;
    if (result.response.statusCode >= 400) markNoReuse((result.response.body as { socket?: object } | undefined)?.socket);
    if (REDIRECTS.has(result.response.statusCode)) {
      // Credentials never follow a redirect: not followed at all, so another host, another port or plain HTTP gets nothing.
      (result.response.body as { destroy?: () => void } | undefined)?.destroy?.();
      throw new CommanderError("connection_failed", "The server redirected the request; redirects are refused", false);
    }
    await this.hooks.afterResponse?.(about);
    return result;
  }
}

export function createS3Transport(config: S3Config, secret: S3Secret, hooks: TransportHooks = {}): S3Transport {
  const agent = createPinnedAgent(config.tlsPin);
  const handler = new GuardedHandler(agent, config, hooks);
  const client = new S3Client({
    endpoint: `https://${config.host}:${config.port}`,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: secret.secretAccessKey, ...(secret.sessionToken ? { sessionToken: secret.sessionToken } : {}) },
    maxAttempts: 1,
    requestHandler: handler,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return {
    client,
    requests: () => handler.requests,
    server: () => handler.lastServer,
    close() { client.destroy(); agent.destroy(); },
  };
}

/** An error and whether the server certainly did not apply the request. */
export interface Translated { error: CommanderError; definite: boolean }

interface Failure { name?: string; message?: string; code?: string; $metadata?: { httpStatusCode?: number }; Code?: string; cause?: unknown }

/**
 * An SDK or network failure as a CommanderError. `definite` is true when the server answered and said the request
 * was not applied (a 4xx); a refusal made here before sending is definite too. A dropped connection, a timeout or a 5xx
 * leaves the outcome of a mutation unknown. No text of the server or of the cause is copied: it could name keys.
 */
export function translateS3Error(error: unknown, signal?: AbortSignal): Translated {
  if (error instanceof CommanderError) return { error, definite: true };
  const failure = (error ?? {}) as Failure;
  if (signal?.aborted || failure.name === "AbortError") return { error: new CommanderError("cancelled", "Cancelled"), definite: false };
  if (failure.cause instanceof CommanderError) return { error: failure.cause, definite: true };
  const status = failure.$metadata?.httpStatusCode;
  const name = failure.name ?? failure.Code ?? failure.code ?? "";
  const refuse = (code: ConstructorParameters<typeof CommanderError>[0], message: string, retryable = false) =>
    ({ error: new CommanderError(code, message, retryable), definite: true });
  if (status !== undefined) {
    if (name === "NoSuchBucket") return refuse("not_found", "The bucket was not found");
    if (status === 404 || name === "NoSuchKey" || name === "NotFound" || name === "NoSuchUpload") return refuse("not_found", "Not found");
    if (status === 412 || name === "PreconditionFailed") return refuse("changed_since_plan", "The object changed");
    if (status === 409) return refuse("changed_since_plan", "The object is being changed by another request");
    if (status === 401 || name === "InvalidAccessKeyId" || name === "SignatureDoesNotMatch" || name === "ExpiredToken") return refuse("auth_failed", "The server rejected the credentials");
    if (status === 403) return refuse("permission_denied", "The server denied access");
    if (status === 416) return refuse("invalid_path", "The requested range is outside the object");
    if (status === 501) return refuse("unsupported", "The server does not support this request");
    if (status === 507 || name === "QuotaExceeded") return refuse("no_space", "The server has no space");
    if (status >= 500 || name === "SlowDown" || name === "RequestTimeout") {
      return { error: new CommanderError("connection_failed", "The server failed to answer", true), definite: false };
    }
    if (status >= 400) return refuse("internal", "The server refused the request");
  }
  return { error: new CommanderError("connection_failed", "The connection to the server failed", true), definite: false };
}
