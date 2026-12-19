// Известные `kind` протокола imperium-fed/1 (protocol.md §2; `health.degraded` — §4) и scope, нужный для операции.

export const KNOWN_KINDS = [
  "join.request", "join.decision", "hello", "hello.ack", "capabilities.snapshot", "preflight.request", "preflight.result",
  "assignment.offer", "assignment.accept", "assignment.reject", "dispatch.registered", "dispatch.bound", "dispatch.unknown",
  "attempt.event", "attempt.result", "attempt.stop", "attempt.stop.ack", "attempt.message", "attempt.view.request",
  "attempt.view.response", "drain", "drain.ack", "revoke", "revoke.ack", "key.rotate", "epoch.advance", "epoch.confirm",
  "reconcile.report", "usage.report", "health.degraded",
] as const;

const KNOWN = new Set<string>(KNOWN_KINDS);
/** Семейства `artifact.*` и `git.*` (§8): подтип после точки обязателен. */
const FAMILIES = ["artifact.", "git."] as const;
/** Рукопожатие: узел ещё не получил scopes, проверка scope к нему не применяется. */
const HANDSHAKE = new Set<string>(["join.request", "join.decision", "hello", "hello.ack"]);

export function isKnownKind(kind: string): boolean {
  if (KNOWN.has(kind)) return true;
  return FAMILIES.some((prefix) => kind.startsWith(prefix) && kind.length > prefix.length);
}

/** Имя scope = первый сегмент `kind`; `null` — scope не требуется. */
export function requiredScope(kind: string): string | null {
  if (HANDSHAKE.has(kind)) return null;
  const dot = kind.indexOf(".");
  return dot === -1 ? kind : kind.slice(0, dot);
}
