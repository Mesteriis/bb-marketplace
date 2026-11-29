import https from "node:https";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { TlsPin } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import { createPinnedAgent, markNoReuse } from "./pinned-tls.ts";

/**
 * The HTTP client of one WebDAV connection (ADR 0003 §2: our own client on `node:https`, the `webdav` package was refused
 * because its `Authorization` followed a redirect to another port). One pinned agent, no retries (the queue decides about
 * repeating), and no redirect is ever followed: a 3xx is an error, so another host, another port or plain HTTP gets
 * neither the request nor the credentials. The `Authorization` header is added here and leaves only through a socket the
 * pinned agent has already verified.
 */
export interface DavConfig {
  host: string;
  port: number;
  root: string;
  username: string;
  tlsPin: TlsPin | null;
}
export interface DavSecret { password: string }

/** Test seams: a held or failed request at the transport. Never set outside tests. */
export interface DavHooks {
  beforeRequest?(request: { method: string; path: string }): Promise<void> | void;
  afterResponse?(request: { method: string; path: string }): Promise<void> | void;
}

export interface DavReply { status: number; headers: IncomingHttpHeaders; body: IncomingMessage; signal: AbortSignal }

export interface DavStream {
  /** Resolves when the chunk was accepted by the connection; rejects when the server already answered or the connection broke. */
  write(chunk: Uint8Array): Promise<void>;
  /** Ends the body and returns the answer. */
  end(): Promise<DavReply>;
  destroy(): void;
}

export interface DavTransport {
  request(spec: { method: string; path: string; headers?: Record<string, string>; body?: Uint8Array | null; signal: AbortSignal }): Promise<DavReply>;
  stream(spec: { method: string; path: string; headers?: Record<string, string>; signal: AbortSignal }): Promise<DavStream>;
  /** `host:port` as it appears in a `Destination` URL. */
  readonly authority: string;
  requests(): number;
  /** The `Server` header of the latest answer: undefined before any, null when the server sent none. */
  server(): string | null | undefined;
  close(): void;
}

const cancelled = () => new CommanderError("cancelled", "Cancelled");
const bare = (host: string) => host.replace(/^\[|\]$/g, "");

/** A network failure as a CommanderError (a refusal made here stays as it is). */
export function translateNetworkError(error: unknown, signal?: AbortSignal): CommanderError {
  if (error instanceof CommanderError) return error;
  if (signal?.aborted || (error as { name?: string } | null)?.name === "AbortError") return cancelled();
  return new CommanderError("connection_failed", "The connection to the server failed", true);
}

/** A status the caller did not expect, as the error it stands for. The text of the server is never copied. */
export function davRefusal(status: number): CommanderError {
  if (status === 401) return new CommanderError("auth_failed", "The server rejected the credentials");
  if (status === 403) return new CommanderError("permission_denied", "The server denied access");
  if (status === 404 || status === 410) return new CommanderError("not_found", "Not found");
  if (status === 405 || status === 501 || status === 415) return new CommanderError("unsupported", "The server does not support this request");
  if (status === 409) return new CommanderError("not_found", "A directory on the path does not exist");
  if (status === 412) return new CommanderError("changed_since_plan", "The entry changed");
  if (status === 423) return new CommanderError("permission_denied", "The entry is locked");
  if (status === 507 || status === 413) return new CommanderError("no_space", "The server has no space");
  if (status === 416) return new CommanderError("invalid_path", "The requested range is outside the file");
  if (status >= 500) return new CommanderError("connection_failed", "The server failed to answer", true);
  return new CommanderError("internal", "The server refused the request");
}

export function createDavTransport(config: DavConfig, secret: DavSecret, hooks: DavHooks = {}): DavTransport {
  const agent = createPinnedAgent(config.tlsPin);
  const authorization = "Basic " + Buffer.from(`${config.username}:${secret.password}`, "utf8").toString("base64");
  const authority = `${config.host}:${config.port}`;
  let requests = 0;
  let lastServer: string | null | undefined;
  let closed = false;

  function begin(spec: { method: string; path: string; headers?: Record<string, string>; signal: AbortSignal }, sendBody: boolean) {
    // The path is the only thing taken from the caller; the address is always the profile's.
    if (!spec.path.startsWith("/") || /[\r\n\0]/.test(spec.path)) throw new CommanderError("invalid_path", "Invalid resource path");
    const request = https.request({
      method: spec.method, agent, host: bare(config.host), port: config.port, path: spec.path,
      servername: /^[\d.:]+$/.test(bare(config.host)) ? undefined : bare(config.host),
      headers: { ...spec.headers, host: authority, authorization, ...(sendBody ? {} : { "content-length": "0" }) },
    });
    const reply = new Promise<DavReply>((resolve, reject) => {
      const stop = () => request.destroy(cancelled());
      spec.signal.addEventListener("abort", stop, { once: true });
      const done = () => spec.signal.removeEventListener("abort", stop);
      request.once("error", (error) => { done(); reject(translateNetworkError(error, spec.signal)); });
      request.once("response", (response) => {
        // The subscription stays until the body is over: a cancel reaches a body that stalls after its headers.
        response.once("close", done);
        const server = response.headers["server"];
        lastServer = typeof server === "string" ? server : null;
        if (response.statusCode! >= 400) markNoReuse(response.socket);
        if (response.statusCode! >= 300 && response.statusCode! < 400) {
          // Credentials never follow a redirect: it is not followed at all.
          response.destroy();
          reject(new CommanderError("connection_failed", "The server redirected the request; redirects are refused", false));
          return;
        }
        resolve({ status: response.statusCode!, headers: response.headers, body: response, signal: spec.signal });
      });
    });
    // A rejected answer nobody awaits yet must not crash the process.
    reply.catch(() => {});
    return { request, reply };
  }

  async function guard(spec: { method: string; path: string; signal: AbortSignal }) {
    if (closed) throw new CommanderError("not_found", "Endpoint is unavailable");
    if (spec.signal.aborted) throw cancelled();
    requests++;
    await hooks.beforeRequest?.({ method: spec.method, path: spec.path });
    if (spec.signal.aborted) throw cancelled();
  }

  return {
    authority,
    async request(spec) {
      await guard(spec);
      const body = spec.body ?? null;
      const { request, reply } = begin({ ...spec, headers: { ...spec.headers, ...(body === null ? {} : { "content-length": String(body.length) }) } }, body !== null);
      request.end(body === null ? undefined : Buffer.from(body.buffer, body.byteOffset, body.length));
      const answer = await reply;
      await hooks.afterResponse?.({ method: spec.method, path: spec.path });
      return answer;
    },
    async stream(spec) {
      await guard(spec);
      const { request, reply } = begin(spec, true);
      let failure: CommanderError | null = null;
      let answered: DavReply | null = null;
      reply.then((value) => { answered = value; }, (error: unknown) => { failure = translateNetworkError(error, spec.signal); });
      return {
        async write(chunk) {
          if (failure) throw failure;
          // An answer before the end of the body (a refusal such as 507) ends the write: nothing more is sent.
          if (answered) { (answered as DavReply).body.destroy(); throw new CommanderError("internal", "The server answered before the body ended"); }
          const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
          await new Promise<void>((resolve, reject) => {
            const broken = (error: Error) => reject(translateNetworkError(error, spec.signal));
            request.once("error", broken);
            request.write(bytes, (error) => { request.off("error", broken); if (error) broken(error); else resolve(); });
          });
        },
        async end() {
          request.end();
          const answer = await reply;
          await hooks.afterResponse?.({ method: spec.method, path: spec.path });
          return answer;
        },
        destroy() { request.destroy(); },
      };
    },
    requests: () => requests,
    server: () => lastServer,
    close() { closed = true; agent.destroy(); },
  };
}

/** At most `limit` bytes of a body; one more byte closes the body and fails. */
export async function readBody(reply: DavReply, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of reply.body) {
      total += (chunk as Buffer).length;
      if (total > limit) {
        reply.body.destroy();
        throw new CommanderError("limit_exceeded", "The server's answer is too large");
      }
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    if (error instanceof CommanderError) throw error;
    throw reply.signal.aborted ? cancelled() : new CommanderError("connection_failed", "The connection to the server failed", true);
  }
  // A body cut short by a cancel ends quietly: that is not a complete answer.
  if (reply.signal.aborted) throw cancelled();
  return Buffer.concat(chunks);
}

/** The first `limit` bytes of a body whose rest is not wanted (a whole-file answer to a ranged request): the rest is dropped. */
export async function readHead(reply: DavReply, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of reply.body) {
      chunks.push(chunk as Buffer);
      total += (chunk as Buffer).length;
      if (total >= limit) break;
    }
  } catch {
    throw reply.signal.aborted ? cancelled() : new CommanderError("connection_failed", "The connection to the server failed", true);
  } finally {
    reply.body.destroy();
  }
  if (reply.signal.aborted) throw cancelled();
  return Buffer.concat(chunks).subarray(0, limit);
}

/** The answer is not needed: read it to the end (or drop it) so the connection can serve the next request. */
export function discard(reply: DavReply): void {
  reply.body.resume();
}
