import type { AdapterResult } from "./errors.ts";

/** Настройки `secret: true` (B10) и файл ключа узла (Q-04). Значение не логируется и не уходит во фронтенд. */
export interface SecretsPort {
  /** `null` — настройка не задана или пуста. Неизвестное имя — `AdapterRejected reason=invalid_request`. */
  readSecret(name: string): Promise<AdapterResult<string | null>>;
  /** Сохраняет значение секретной настройки; `null` снимает его. */
  writeSecret(name: string, value: string | null): Promise<AdapterResult<void>>;
  /** Материал приватного ключа узла; `null` — файла нет. При `key_state='key_missing'` — `AdapterRejected`. */
  readNodeKey(): Promise<AdapterResult<string | null>>;
  /** Записывает ключ узла файлом 0600 в каталоге файлов плагина (атомарно: временный файл и переименование). */
  writeNodeKey(material: string): Promise<AdapterResult<void>>;
}

/** Синхронное чтение известных значений для очистки (P7-08b). Значения не логируются и не записываются. */
export interface KnownValuesPort {
  known(): readonly { readonly ref: string; readonly value: string }[];
}
