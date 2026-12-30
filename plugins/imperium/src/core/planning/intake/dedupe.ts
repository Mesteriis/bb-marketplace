// P5-02 (D539): устойчивый идентификатор приёма — UUIDv7 по форме, только из тройки сообщения. Он станет `command_id` операции
// и `source_command_id` запроса. Поле времени такого UUIDv7 временем не является: время сообщения несёт `sourceTs`.
import { encodeUuidV7 } from "../../domain/index.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";

export interface MessageRef {
  readonly nodeId: string;
  readonly threadId: string;
  readonly messageId: string;
}

export function intakeCommandId({ nodeId, threadId, messageId }: MessageRef): string {
  const hash = sha256Hex(canonicalJson([nodeId, threadId, messageId]));
  // 48 бит «времени» — первые 12 знаков хэша, «случайные» 10 байт — следующие 20 знаков.
  const random = Uint8Array.from({ length: 10 }, (_, i) => Number.parseInt(hash.slice(12 + i * 2, 14 + i * 2), 16));
  const id = encodeUuidV7(Number.parseInt(hash.slice(0, 12), 16), random);
  if (!id.ok) throw new Error(id.error.message);
  return id.value;
}
