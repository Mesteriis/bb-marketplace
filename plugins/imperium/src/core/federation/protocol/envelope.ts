// Конверт протокола imperium-fed/1 (ADR-0008 §3, protocol.md §2): форма, разбор, подпись.
// Подпись ведёт порт-подписант: материал ключа в ядро не передаётся (T257, M-3). Подпись — Ed25519 над UTF-8 байтами
// канонического JSON (RFC 8785) всего конверта, включая неизвестные поля; в заголовке `x-imperium-sig` — 128 знаков hex (нижний регистр).
import { canonicalize, utf8Encode } from "./canonical-json.ts";

export const PROTO = "imperium-fed/1";
export const SIGNATURE_HEADER = "x-imperium-sig";
/** Размер конверта по умолчанию (protocol.md §13). */
export const DEFAULT_MAX_ENVELOPE_BYTES = 1_048_576;

export interface Envelope {
  readonly proto: typeof PROTO;
  readonly cluster_id: string;
  readonly from_node: string;
  readonly to_node: string;
  /** Отпечаток ключа получателя: SHA-256 публичного ключа, 64 знака hex. */
  readonly to_key_fp: string;
  readonly epoch: number;
  /** Счётчик канала «отправитель→получатель», ≥ 1; отвечает только за replay. */
  readonly chan_seq: number;
  readonly msg_id: string;
  readonly kind: string;
  readonly correlation_id: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /** Только информативно: в защите от повтора не участвует. */
  readonly sent_source_ts: number;
  /** Получатель обязан понимать `kind`, иначе `UnsupportedKind` (protocol.md §1). */
  readonly required?: boolean;
}

/** Разобранный конверт и все поля как пришли (неизвестные сохраняются для журнала). */
export interface ParsedEnvelope {
  readonly envelope: Envelope;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface EnvelopeSignerPort {
  /** Ed25519 над байтами; результат — 128 знаков hex в нижнем регистре. */
  sign(message: Uint8Array): string;
}

export interface SignedEnvelope {
  /** Каноническая строка JCS — она же тело запроса. */
  readonly body: string;
  readonly signature: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;
export const SIGNATURE_HEX = /^[0-9a-f]{128}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** `proto` читается отдельно: чужая версия отвечает `UnsupportedProtocol`, а не «плохая форма». */
export function protoOf(value: unknown): unknown {
  return isObject(value) ? value["proto"] : undefined;
}

const intAtLeast = (x: unknown, min: number): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= min;

function hasRoutingFields(v: Record<string, unknown>): boolean {
  if (v["proto"] !== PROTO) return false;
  if (!nonEmpty(v["cluster_id"])) return false;
  if (typeof v["from_node"] !== "string" || !UUID.test(v["from_node"])) return false;
  if (typeof v["to_node"] !== "string" || !UUID.test(v["to_node"])) return false;
  return true;
}

function hasChannelFields(v: Record<string, unknown>): boolean {
  if (typeof v["to_key_fp"] !== "string" || !FINGERPRINT.test(v["to_key_fp"])) return false;
  if (!intAtLeast(v["epoch"], 0) || !intAtLeast(v["chan_seq"], 1)) return false;
  if (typeof v["msg_id"] !== "string" || !UUID_V7.test(v["msg_id"])) return false;
  return true;
}

function hasMessageFields(v: Record<string, unknown>): boolean {
  if (!nonEmpty(v["kind"]) || !nonEmpty(v["correlation_id"])) return false;
  if (!isObject(v["payload"])) return false;
  if (!intAtLeast(v["sent_source_ts"], 0)) return false;
  if (v["required"] !== undefined && typeof v["required"] !== "boolean") return false;
  return true;
}

/** `null` — форма неверна. `proto` здесь уже должен быть `imperium-fed/1`. */
export function parseEnvelope(value: unknown): ParsedEnvelope | null {
  if (!isObject(value)) return null;
  const v = value;
  if (!hasRoutingFields(v)) return null;
  if (!hasChannelFields(v)) return null;
  if (!hasMessageFields(v)) return null;
  return { envelope: v as unknown as Envelope, raw: v };
}

/** Каноническое тело и подпись. Порядок ключей на входе значения не имеет. */
export function signEnvelope(envelope: Envelope, signer: EnvelopeSignerPort): SignedEnvelope {
  const body = canonicalize(envelope, { safeIntegers: true });
  return { body, signature: signer.sign(utf8Encode(body)) };
}
