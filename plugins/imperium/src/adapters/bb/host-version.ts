// Источник версии хост-SDK для зонда (P3C-05b, ADR-0004 §3.3 п.1, T229 R-05): `hostVersion()` внедряется в `ProbeDeps`.
// В публичном SDK 0.6.255 версии хоста нет (`status.get` её не несёт), поэтому источник подключает композиция (P3C-06), а пока его нет — `null`
// и `sdk_version = NULL` (функции это не блокирует). Версия компиляции (`@get-bb/plugin-sdk` из package.json) источником версии хоста не является.
// Значение проверяется как версия: произвольный текст хоста в `adapter_capability.sdk_version` не попадает.

export type HostVersionSource = () => unknown;

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const MAX_LENGTH = 64;

/** `() => Promise<string | null>`: не бросает; всё, что не похоже на версию, — `null`. */
export function createHostVersion(source?: HostVersionSource): () => Promise<string | null> {
  return async () => {
    if (source === undefined) return null;
    try {
      const raw: unknown = await source();
      if (typeof raw !== "string") return null;
      const value = raw.trim();
      return value.length <= MAX_LENGTH && VERSION.test(value) ? value : null;
    } catch {
      return null;
    }
  };
}

/** Источника версии нет: `null`. */
export const hostVersion: () => Promise<string | null> = createHostVersion();
