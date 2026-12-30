// P7-08b: снимок известных значений — секретные настройки и ключ узла, только в памяти: на диск и в журнал не попадают.
// Одно замыкание на регистрацию плагина; из него же очиститель для единицы работы и логов.
import { createSanitizer } from "../../core/context/sanitizer.ts";
import { MASK_ONLY, type SecretEntry } from "../../core/context/sensitive/value-ref.ts";
import type { AdapterResult, SecretsPort } from "../../core/ports/index.ts";
import type { KnownValuesPort } from "../../core/ports/credential-store.ts";
import type { Sanitizer } from "../../core/storage/sanitizer.ts";
import type { KeyState, SecretSettingsSdk } from "./credential-store.ts";

/** Имя ссылки ключа узла: настройки у него нет, это файл. */
export const NODE_KEY_REF = "node_key";

export interface SnapshotSources {
  /** Имена секретных настроек — те же, что объявлены дескрипторами. */
  readonly names: readonly string[];
  readonly settings: SecretSettingsSdk;
  readonly secrets: Pick<SecretsPort, "readNodeKey">;
  readonly keyState: () => KeyState;
}

export interface SensitiveSnapshot extends KnownValuesPort {
  /** Очистка по нынешнему списку. До загрузки «текст» не проверить, запись очищается по форме и именам полей. */
  readonly sanitizer: Sanitizer;
  /** Подписка на изменения ставится здесь, до первого чтения. */
  attach(sources: SnapshotSources): void;
  /** Секретные настройки одним чтением: что прочитано, либо `null` при отказе. */
  refreshSettings(): Promise<SettingValues | null>;
  /** Ключ узла; при `key_missing` не читается. `false` — не получен. */
  refreshKey(): Promise<boolean>;
  /** Оба источника; `false` — обязательный источник не получен. */
  refresh(): Promise<boolean>;
  loaded(): boolean;
  /** Порт секретов, после записи через который снимок уже новый. */
  tracked(port: SecretsPort): SecretsPort;
  /** То же для того, кто пишет один файл ключа узла (участок идентичности, P31-05b). */
  trackedKeys<T extends Pick<SecretsPort, "writeNodeKey">>(keys: T): T;
}

/** Нынешние значения и не более одного прежнего на имя (Q-48): прежнее только маскируется. */
function createValues() {
  const current = new Map<string, string>();
  const previous = new Map<string, string>();
  const generations = new Map<string, number>();
  const generation = (name: string): number => generations.get(name) ?? 0;
  return {
    generation,
    put(name: string, value: unknown): void {
      const next = typeof value === "string" ? value : "";
      const old = current.get(name) ?? "";
      generations.set(name, generation(name) + 1);
      if (next === old) return;
      if (old !== "") previous.set(name, old);
      if (next === "") current.delete(name);
      else current.set(name, next);
    },
    entries: (): readonly SecretEntry[] => [
      ...[...current].map(([ref, value]) => ({ ref, value })),
      ...[...previous.values()].map((value) => ({ ref: MASK_ONLY, value })),
    ],
  };
}

type SettingValues = Awaited<ReturnType<SecretSettingsSdk["get"]>>;

async function readSettings(values: ReturnType<typeof createValues>, sources: SnapshotSources): Promise<SettingValues | null> {
  // Поколение до запроса: значение, пришедшее через `onChange`, пока ответ шёл, ответ не затирает.
  const before = sources.names.map(values.generation);
  try {
    const settings = await sources.settings.get();
    sources.names.forEach((name, at) => {
      if (values.generation(name) === before[at]) values.put(name, settings[name]);
    });
    return settings;
  } catch {
    return null;
  }
}

async function readKey(values: ReturnType<typeof createValues>, sources: SnapshotSources): Promise<boolean> {
  if (sources.keyState() === "key_missing") return true;
  const before = values.generation(NODE_KEY_REF);
  const key = await sources.secrets.readNodeKey();
  if (key.ok && values.generation(NODE_KEY_REF) === before) values.put(NODE_KEY_REF, key.value);
  return key.ok;
}

const after = async <T>(written: Promise<AdapterResult<T>>, apply: () => void): Promise<AdapterResult<T>> => {
  const result = await written;
  if (result.ok) apply();
  return result;
};

export function createSensitiveSnapshot(): SensitiveSnapshot {
  const values = createValues();
  let sources: SnapshotSources | undefined;
  // Загружен — когда хотя бы раз получены оба источника.
  const got = { settings: false, key: false };
  const loaded = (): boolean => got.settings && got.key;
  const refreshSettings = async (): Promise<SettingValues | null> => {
    const read = sources === undefined ? null : await readSettings(values, sources);
    got.settings ||= read !== null;
    return read;
  };
  const refreshKey = async (): Promise<boolean> => {
    const read = sources !== undefined && (await readKey(values, sources));
    got.key ||= read;
    return read;
  };
  const known = (): readonly SecretEntry[] => values.entries();
  const trackedKeys = <T extends Pick<SecretsPort, "writeNodeKey">>(keys: T): T => ({
    ...keys,
    writeNodeKey: (material: string) => after(keys.writeNodeKey(material), () => values.put(NODE_KEY_REF, material)),
  });
  return {
    known,
    sanitizer: createSanitizer(() => (loaded() ? known() : null)),
    attach(next) {
      sources = next;
      next.settings.onChange?.((settings) => {
        for (const name of next.names) values.put(name, settings[name]);
      });
    },
    refreshSettings,
    refreshKey,
    async refresh() {
      const settings = await refreshSettings();
      const key = await refreshKey();
      return settings !== null && key;
    },
    loaded,
    trackedKeys,
    tracked: (port) => trackedKeys({
      ...port,
      writeSecret: (name, value) => after(port.writeSecret(name, value), () => values.put(name, value)),
    }),
  };
}
