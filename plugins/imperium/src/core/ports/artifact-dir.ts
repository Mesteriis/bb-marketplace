import type { AdapterResult } from "./errors.ts";

/**
 * Каталог файлов плагина (`bb.storage.experimental_directory()`, ADR-0004 B9): тела артефактов, ключ узла.
 * Хост создаёт каталог с режимом 0700 и удаляет его при деинсталляции (ADR-0002 §5).
 */
export interface ArtifactDirPort {
  /**
   * Абсолютный путь каталога. Если API хоста недоступно — `AdapterUnavailable` с `originalDetail="ArtifactStoreUnavailable"`:
   * остальные функции плагина при этом работают.
   */
  directory(): AdapterResult<string>;
}
