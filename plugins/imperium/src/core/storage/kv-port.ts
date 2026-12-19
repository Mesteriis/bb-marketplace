// Порт мелких флагов (ADR-0004 B8: `bb.storage.kv`). Домен тут не хранится: единственный потребитель ядра —
// зеркало счётчика поколения `persist_gen` (ADR-0002 §5), которое переживает откат `data.db`.
// Интерфейс асинхронный, как у хоста: `get`/`set` возвращают промисы.
export interface KvPort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}
