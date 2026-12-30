// Проверки входящего конверта в порядке ADR-0008 §3 (P31-02). Чистая функция: состояние получателя приходит через `VerifyContext`.
// Порядок (первый отказ побеждает): размер → разбор → proto → адресат (`cluster_id`, `to_node`, `to_key_fp`) → допуск отправителя →
// подпись → известность `kind` → `epoch` → replay (`msg_id`, `chan_seq`) → scope. Подпись не проверяется до первых четырёх шагов.
// Применение сообщения, запись в `inbox` и ответ — не здесь (P31-05/06): верификатор ничего не записывает.
import { canonicalBytes, exceedsJsonDepth, utf8Decode } from "./canonical-json.ts";
import { parseEnvelope, protoOf, PROTO, SIGNATURE_HEX, type Envelope } from "./envelope.ts";
import { fedError, type FedError, type FedErrorCode } from "./errors.ts";
import { isKnownKind, requiredScope } from "./kinds.ts";

export interface SignatureVerifierPort {
  /** Ed25519: `true` только для верной подписи; не бросает исключений. */
  verify(publicKeyHex: string, message: Uint8Array, signatureHex: string): boolean;
}

export type PeerStatus = "admitted" | "pending" | "revoked" | "quarantined";

export interface PeerRecord {
  readonly nodeId: string;
  readonly status: PeerStatus;
  readonly publicKeyHex: string;
  readonly scopes: ReadonlySet<string>;
}

export interface InboxView {
  /** Наибольший принятый `chan_seq` канала от узла; 0 — ничего не принято. */
  lastChanSeq(fromNode: string): number;
  /** Сохранённый результат по `(from_node, msg_id)`; `undefined` — такого сообщения не было. */
  seen(fromNode: string, msgId: string): { readonly result: unknown } | undefined;
}

export interface VerifyContext {
  /** Идентификатор своего кластера: конверт чужого кластера отвергается на шаге адресата (ADR-0008 §3). */
  readonly selfClusterId: string;
  readonly selfNodeId: string;
  readonly selfKeyFingerprint: string;
  readonly maxBytes: number;
  readonly knownEpoch: () => number;
  /** `null` — узел неизвестен. */
  readonly peer: (nodeId: string) => PeerRecord | null;
  readonly inbox: InboxView;
  readonly verifier: SignatureVerifierPort;
}

export type VerifyResult =
  | { readonly ok: true; readonly envelope: Envelope; readonly raw: Readonly<Record<string, unknown>>; readonly unknownKind: boolean }
  | { readonly ok: false; readonly error: FedError; /** Прежний результат при `Replay`. */ readonly previous?: unknown };

const reject = (code: FedErrorCode, previous?: unknown, override?: { readonly retryable?: boolean }): VerifyResult =>
  previous === undefined ? { ok: false, error: fedError(code, override) } : { ok: false, error: fedError(code, override), previous };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const STATUS_ERROR: Readonly<Record<Exclude<PeerStatus, "admitted">, FedErrorCode>> = {
  pending: "NotAdmitted", revoked: "Revoked", quarantined: "Quarantined",
};

/** Не бросает: любой сбой внутри (в том числе источников состояния хоста) — `PeerInternal`; сбой разбора и подписи — `BadSignature`. */
export function verifyEnvelope(body: Uint8Array, signatureHex: string, ctx: VerifyContext): VerifyResult {
  try {
    return verifyInner(body, signatureHex, ctx);
  } catch {
    // Текст исключения наружу не уходит: он может содержать фрагменты недоверенного ввода.
    return reject("PeerInternal");
  }
}

function verifyInner(body: Uint8Array, signatureHex: string, ctx: VerifyContext): VerifyResult {
  // 1. Размер: до разбора и до подписи. Отдельного кода «слишком большой» в закрытом списке нет — `CapacityExceeded`;
  //    повтор того же конверта бесполезен, поэтому `retryable=false` (расхождение с «по коду» §12 — заявка архитектору).
  if (body.length > ctx.maxBytes) return reject("CapacityExceeded", undefined, { retryable: false });

  // 2. Разбор. Нечитаемое тело не опознано как конверт и не может быть подлинным.
  let value: unknown;
  try {
    const text = utf8Decode(body);
    if (text === null) return reject("BadSignature");
    // Глубина — до любой рекурсии (разбор и канонизация).
    if (exceedsJsonDepth(text)) return reject("BadSignature");
    value = JSON.parse(text);
  } catch {
    return reject("BadSignature");
  }
  // 3. Версия протокола — раньше формы: чужая версия может иметь другую форму.
  if (protoOf(value) !== PROTO) return typeof value === "object" && value !== null && !Array.isArray(value) ? reject("UnsupportedProtocol") : reject("BadSignature");
  const parsed = parseEnvelope(value);
  if (parsed === null) return reject("BadSignature");
  const { envelope, raw } = parsed;

  // 4. Адресат: подмена, пересылка и конверт чужого кластера (даже подписанный допущенным узлом). Всё — до допуска и подписи.
  if (envelope.cluster_id !== ctx.selfClusterId || envelope.to_node !== ctx.selfNodeId || envelope.to_key_fp !== ctx.selfKeyFingerprint) return reject("WrongRecipient");

  // 5. Допуск отправителя.
  const peer = ctx.peer(envelope.from_node);
  if (peer === null) return reject("NotAdmitted");
  if (peer.status !== "admitted") return reject(STATUS_ERROR[peer.status]);

  // 6. Подпись над полученными байтами. Тело обязано быть каноническим (RFC 8785): иначе одна подпись покрывала бы разные тексты
  //    (пробелы, дубли ключей, «-0», числа вне точности, экранированные имена). Дубль ключа после разбора исчезает и тоже расходится с телом.
  if (!SIGNATURE_HEX.test(signatureHex)) return reject("BadSignature");
  let canonical: Uint8Array;
  try {
    canonical = canonicalBytes(raw, { safeIntegers: true });
  } catch {
    return reject("BadSignature");
  }
  if (!sameBytes(canonical, body)) return reject("BadSignature");
  let genuine = false;
  try {
    genuine = ctx.verifier.verify(peer.publicKeyHex, body, signatureHex);
  } catch {
    genuine = false;
  }
  if (!genuine) return reject("BadSignature");

  // 7. Известность kind: только после подписи — до неё поле недоверенное.
  const known = isKnownKind(envelope.kind);
  if (!known && envelope.required === true) return reject("UnsupportedKind");

  // 8. Эпоха.
  if (envelope.epoch < ctx.knownEpoch()) return reject("StaleEpoch");

  // 9. Replay: повтор msg_id возвращает прежний результат; chan_seq строго возрастает (пропуски вперёд допустимы).
  const seen = ctx.inbox.seen(envelope.from_node, envelope.msg_id);
  if (seen !== undefined) return reject("Replay", seen.result ?? null);
  if (envelope.chan_seq <= ctx.inbox.lastChanSeq(envelope.from_node)) return reject("Replay");

  // 10. Права узла на операцию. Неизвестному kind scope не сопоставить: он принят как есть и ждёт журнала.
  if (known) {
    const scope = requiredScope(envelope.kind);
    if (scope !== null && !peer.scopes.has(scope)) return reject("OutOfScope");
  }
  return { ok: true, envelope, raw, unknownKind: !known };
}
