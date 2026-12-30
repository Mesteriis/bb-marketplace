// P3C-06 (T736-03): генераторы идентификаторов. Время и случайные байты приходят снаружи, кодирование — в домене; ни
// счётчика, ни резерва: одинаковые байты дают одинаковый идентификатор.
import { randomBytes } from "node:crypto";
import { encodeUlid, encodeUuidV7 } from "../../core/domain/index.ts";

export type ByteSource = (size: number) => Uint8Array;

type Encode = typeof encodeUlid;

const generator = (encode: Encode) => (now: () => number, bytes: ByteSource = randomBytes) => (): string => {
  const id = encode(now(), bytes(10));
  if (!id.ok) throw new Error(id.error.code);
  return id.value;
};

/** Идентификаторы строк (ULID): задачи, попытки, назначения, события. */
export const createEntityIds = generator(encodeUlid);

/** Идентификаторы намерений (UUIDv7, ADR-0006 §1): их требует конверт команды. */
export const createCommandIds = generator(encodeUuidV7);
