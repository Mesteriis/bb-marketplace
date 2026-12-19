// Хэш запроса запуска треда (ADR-0005 §1 п.1–2): по нему «тот же запрос» отличается от подмены под тем же dispatch_id.
// Метаданные запроса в хэш не входят: в них лежит сам хэш. Время и идентификаторы строки outbox — тоже вне запроса.
import type { SpawnThreadRequest } from "../../ports/index.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";

export type HashableSpawnRequest = Omit<SpawnThreadRequest, "metadata"> & { readonly metadata?: unknown };

/** sha256 (hex) канонического JSON запроса без `metadata`; ключи по алфавиту, `undefined` у ключа пропускается. */
export function spawnPayloadHash(request: HashableSpawnRequest): string {
  const { metadata: _metadata, ...rest } = request;
  return sha256Hex(canonicalJson(rest));
}
