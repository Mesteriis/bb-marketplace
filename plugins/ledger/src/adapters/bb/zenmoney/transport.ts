// The only way out of Ledger to ZenMoney: `POST /oauth2/token/` and `POST /v8/diff/` on https://api.zenmoney.ru, with a
// deadline, no redirects and a bounded answer. Failures carry fixed messages: never the answer, a token or a key.
import { diffPath, tokenPath, zenmoneyOrigin, type DiffRequest } from "../../../core/zenmoney/api.ts";

export type ZenmoneyFailure = "rejected" | "refused" | "too_large" | "timeout" | "unreachable" | "invalid";
const messages: Record<ZenmoneyFailure, string> = {
  rejected: "ZenMoney не принял токен доступа.",
  refused: "ZenMoney отклонил запрос.",
  too_large: "Ответ ZenMoney больше 50 МБ: синхронизация остановлена.",
  timeout: "ZenMoney не ответил вовремя.",
  unreachable: "ZenMoney недоступен.",
  invalid: "Ответ ZenMoney не прошёл проверку.",
};

export class ZenmoneyError extends Error {
  readonly failure: ZenmoneyFailure;
  readonly status: number | null;
  constructor(failure: ZenmoneyFailure, status: number | null = null) {
    super(messages[failure]);
    this.name = "ZenmoneyError";
    this.failure = failure;
    this.status = status;
  }
}

export const maxAnswerBytes = 50 * 1024 * 1024;

async function readBounded(response: Response, limit: number) {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limit) {
    await response.body?.cancel();
    throw new ZenmoneyError("too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new ZenmoneyError("too_large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export type ZenmoneyTransport = {
  token(form: string, signal?: AbortSignal): Promise<unknown>;
  diff(accessToken: string, body: DiffRequest, signal?: AbortSignal): Promise<unknown>;
};

export function zenmoneyTransport(options: { timeoutMs?: number; maxBytes?: number } = {}): ZenmoneyTransport {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? maxAnswerBytes;
  async function post(path: typeof tokenPath | typeof diffPath, headers: Record<string, string>, body: string, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(new URL(path, zenmoneyOrigin), { method: "POST", headers: { accept: "application/json", ...headers }, body,
        redirect: "error", signal: combined });
    } catch {
      signal?.throwIfAborted();
      throw new ZenmoneyError(timeout.aborted ? "timeout" : "unreachable");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ZenmoneyError(response.status === 401 ? "rejected" : response.status >= 400 && response.status < 500 ? "refused" : "unreachable",
        response.status);
    }
    let text: string;
    try {
      text = await readBounded(response, maxBytes);
    } catch (error) {
      if (error instanceof ZenmoneyError) throw error;
      signal?.throwIfAborted();
      throw new ZenmoneyError(timeout.aborted ? "timeout" : "unreachable");
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ZenmoneyError("invalid");
    }
  }
  return {
    token: (form, signal) => post(tokenPath, { "content-type": "application/x-www-form-urlencoded" }, form, signal),
    diff: (accessToken, body, signal) => post(diffPath, { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      JSON.stringify({ currentClientTimestamp: body.currentClientTimestamp, serverTimestamp: body.serverTimestamp }), signal),
  };
}
