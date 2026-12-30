// Адаптер каталога файлов плагина поверх `bb.storage.experimental_directory()` (P3C-04, ADR-0004 B9, ADR-0002 §8).
// API экспериментальный и есть не во всех версиях SDK (нет в 0.6.132): отсутствие или сбой — `ArtifactStoreUnavailable`
// (`AdapterUnavailable` с `reason="artifact_store_unavailable"`, C-PORTS-1 1.2), остальные функции плагина работают.
// `originalDetail` — оригинал хоста без изменений: при исключении `experimental_directory()` это его текст, иначе поля нет.
// Режим каталога 0700 выставляет хост; проверка на настоящем хосте — ADR4:D-1 (P3C-07).
import { isAbsolute } from "node:path";
import type { PluginStorage } from "@get-bb/plugin-sdk";
import { adapterError, type AdapterResult, type ArtifactDirPort } from "../../core/ports/index.ts";

/** `experimental_directory` может отсутствовать: проверяется `typeof`, а не тип. */
export type ArtifactDirSdk = Partial<Pick<PluginStorage, "experimental_directory">>;

const unavailable = (message: string, originalDetail?: string): AdapterResult<never> => ({
  ok: false,
  error: adapterError("AdapterUnavailable", message, {
    reason: "artifact_store_unavailable",
    ...(originalDetail === undefined ? {} : { originalDetail }),
  }),
});

export function createArtifactDir(storage: ArtifactDirSdk): ArtifactDirPort {
  return {
    directory(): AdapterResult<string> {
      if (typeof storage.experimental_directory !== "function") {
        return unavailable("Каталог файлов плагина недоступен: эта версия BB не предоставляет bb.storage.experimental_directory().");
      }
      try {
        const path = storage.experimental_directory();
        if (typeof path !== "string" || !isAbsolute(path)) return unavailable("Хост вернул недопустимый путь каталога файлов плагина.");
        return { ok: true, value: path };
      } catch (error) {
        return unavailable("Каталог файлов плагина не создан хостом.", error instanceof Error ? error.message : String(error));
      }
    },
  };
}
