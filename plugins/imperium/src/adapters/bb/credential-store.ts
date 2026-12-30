// Адаптер секретов (P3C-04, ADR-0004 B10, Q-04/D6): настройки `secret: true` и файл ключа узла.
//  - Значения секретных настроек читает только этот адаптер (`PluginSettingsHandle.get()`), наружу они выходят лишь через
//    `SecretsPort`; в `status()` (представление для RPC/UI) только «задан/не задан»; в сообщения об ошибках значения не попадают.
//  - Ключ узла — файл `node.key` режима 0600 в каталоге файлов плагина (`experimental_directory()`), запись атомарная
//    (временный файл → переименование). Каталог и файл удаляются при деинсталляции (ADR-0002 §5: `key_missing`).
//  - При `key_state='key_missing'` ключ не читается (отказ), даже если файл есть; писать можно: это путь восстановления.
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginSettingValue } from "@get-bb/plugin-sdk";
import { adapterError, type AdapterResult, type ArtifactDirPort, type SecretsPort } from "../../core/ports/index.ts";

/** Подмножество `PluginSettingsHandle`, которое использует адаптер. */
export interface SecretSettingsSdk {
  get(): Promise<Readonly<Record<string, PluginSettingValue | undefined>>>;
  experimental_set(values: Readonly<Record<string, PluginSettingValue | null>>): Promise<unknown>;
  /** Изменение значений любой записью, в том числе из панели (P7-08b). У хоста есть всегда; у двойников тестов — не везде. */
  onChange?(listener: (next: Readonly<Record<string, PluginSettingValue | undefined>>) => void): void;
}

export type KeyState = "ok" | "key_missing";

/** Дескриптор секретной настройки: `bb.settings.define` хранит значение в файле 0600 и не шлёт его во фронтенд только при `secret: true`. */
export interface SecretDescriptor {
  readonly type: "string";
  readonly label: string;
  readonly secret?: true;
}

export interface SecretsDeps {
  readonly settings: SecretSettingsSdk;
  /**
   * Настройки, которые порт считает секретами. Каждая обязана быть объявлена с `secret: true` (S-02): иначе значение легло бы
   * в базу хоста и ушло во фронтенд. Нарушение — отказ при сборке адаптера. Этими же дескрипторами плагин вызывает
   * `bb.settings.define`.
   */
  readonly descriptors: Readonly<Record<string, SecretDescriptor>>;
  readonly dir: ArtifactDirPort;
  /** `meta.key_state` на момент вызова. */
  readonly keyState: () => KeyState;
}

export interface HostSecrets {
  readonly port: SecretsPort;
  /** Представление для RPC/UI: задан ли секрет. Значений не содержит; сбой хоста — `AdapterUnavailable` без текста хоста. */
  status(): Promise<AdapterResult<Record<string, "set" | "unset">>>;
}

/** Дескрипторы секретных настроек по именам и подписям: единственный способ объявить секрет для `bb.settings.define`. */
export const secretSettingDescriptors = (labels: Readonly<Record<string, string>>): Record<string, SecretDescriptor & { readonly secret: true }> =>
  Object.fromEntries(Object.entries(labels).map(([name, label]) => [name, { type: "string", label, secret: true }] as const));

export const NODE_KEY_FILE = "node.key";

const ok = <T>(value: T): AdapterResult<T> => ({ ok: true, value });
const rejected = (message: string, extras: { reason?: "invalid_request" | "key_missing" | "key_file_mode" } = {}): AdapterResult<never> => ({
  ok: false,
  error: adapterError("AdapterRejected", message, extras),
});
const unavailable = (message: string): AdapterResult<never> => ({ ok: false, error: adapterError("AdapterUnavailable", message) });

/** Чтение файла ключа: только обычный файл режима 0600; отсутствие файла — `null`. */
function readKeyFile(path: string): AdapterResult<string | null> {
  const tooOpen = () =>
    rejected("Файл ключа узла не обычный файл режима 0600 (ссылка или права для других пользователей): чтение отклонено.", { reason: "key_file_mode" });
  let fd: number | undefined;
  try {
    // O_NOFOLLOW: символическая ссылка на месте ключа не читается (ELOOP), подмена между проверкой и чтением невозможна.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o077) !== 0) return tooOpen();
    return ok(readFileSync(fd, "utf8"));
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return ok(null);
    if (code === "ELOOP") return tooOpen();
    return unavailable("Файл ключа узла не прочитан.");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Атомарная запись файла ключа режима 0600: временный файл, переименование, `fsync` файла и каталога. */
function writeKeyFile(path: string, material: string): AdapterResult<void> {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeSync(fd, material);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
    // Без fsync каталога при сбое питания переименование может пропасть.
    const dirFd = openSync(dirname(path), constants.O_RDONLY);
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
    return ok(undefined);
  } catch {
    rmSync(tmp, { force: true });
    return unavailable("Файл ключа узла не записан.");
  }
}

/**
 * Файл ключа узла — отдельно от секретных настроек (P31-05b, D860): участок идентичности узла получает только это, доступа к
 * настройкам у него нет. Приватный материал наружу хранилища не выходит иначе как вызывающему `readNodeKey`.
 */
export function createNodeKeyStore(deps: Pick<SecretsDeps, "dir" | "keyState">): Pick<SecretsPort, "readNodeKey" | "writeNodeKey"> {
  const keyPath = (): AdapterResult<string> => {
    const dir = deps.dir.directory();
    return dir.ok ? ok(join(dir.value, NODE_KEY_FILE)) : dir;
  };

  return {
    async readNodeKey() {
      if (deps.keyState() === "key_missing") {
        return rejected("Ключ узла отсутствует: узел не активен до нового допуска владельцем.", { reason: "key_missing" });
      }
      const path = keyPath();
      return path.ok ? readKeyFile(path.value) : path;
    },

    async writeNodeKey(material) {
      if (material === "") return rejected("Пустой материал ключа узла.", { reason: "invalid_request" });
      const path = keyPath();
      return path.ok ? writeKeyFile(path.value, material) : path;
    },
  };
}

/** Секретные настройки обязаны быть объявлены с `secret: true` (S-02); нарушение — отказ при сборке адаптера. */
function assertSecretNames(names: readonly string[], descriptors: SecretsDeps["descriptors"]): void {
  if (names.length === 0) throw new Error("Адаптер секретов: список секретных настроек пуст.");
  const plain = names.filter((n) => descriptors[n]?.secret !== true);
  if (plain.length > 0) {
    throw new Error(`Адаптер секретов: настройки ${plain.join(", ")} объявлены без secret: true — значение ушло бы в базу хоста и во фронтенд.`);
  }
}

export function createSecrets(deps: SecretsDeps): HostSecrets {
  const names = Object.keys(deps.descriptors);
  assertSecretNames(names, deps.descriptors);
  const known = (name: string): boolean => names.includes(name);
  const unknownName = (): AdapterResult<never> => rejected("Неизвестное имя секрета.", { reason: "invalid_request" });

  const port: SecretsPort = {
    async readSecret(name) {
      if (!known(name)) return unknownName();
      try {
        const value = (await deps.settings.get())[name];
        return ok(typeof value === "string" && value !== "" ? value : null);
      } catch {
        return unavailable("Настройки плагина недоступны.");
      }
    },

    async writeSecret(name, value) {
      if (!known(name)) return unknownName();
      try {
        await deps.settings.experimental_set({ [name]: value });
        return ok(undefined);
      } catch {
        // Текст ошибки хоста может содержать переданное значение: наружу он не идёт.
        return unavailable("Хост не сохранил секретную настройку.");
      }
    },

    ...createNodeKeyStore(deps),
  };

  return {
    port,
    async status() {
      try {
        const values = await deps.settings.get();
        return ok(Object.fromEntries(names.map((n) => [n, typeof values[n] === "string" && values[n] !== "" ? "set" : "unset"] as const)));
      } catch {
        return unavailable("Настройки плагина недоступны.");
      }
    },
  };
}
