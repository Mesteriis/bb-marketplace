// Фейк SecretsPort в памяти (C-PORTS-1 1.2). Не импортируется из src/**.
import { adapterError, type AdapterResult, type SecretsPort } from "../../src/core/ports/index.ts";

export interface FakeSecrets extends SecretsPort {
  /** Переключатель состояния ключа (`meta.key_state`). */
  setKeyState(state: "ok" | "key_missing"): void;
}

const ok = <T>(value: T): AdapterResult<T> => ({ ok: true, value });
const bad = (message: string, reason?: "invalid_request" | "key_missing"): AdapterResult<never> => ({
  ok: false,
  error: adapterError("AdapterRejected", message, reason ? { reason } : {}),
});

export function createFakeSecrets(names: readonly string[]): FakeSecrets {
  const values = new Map<string, string>();
  let nodeKey: string | null = null;
  let keyState: "ok" | "key_missing" = "ok";
  return {
    setKeyState: (s) => {
      keyState = s;
    },
    readSecret: async (n) => (names.includes(n) ? ok(values.get(n) ?? null) : bad("Неизвестное имя секрета.", "invalid_request")),
    writeSecret: async (n, v) => {
      if (!names.includes(n)) return bad("Неизвестное имя секрета.", "invalid_request");
      if (v === null) values.delete(n);
      else values.set(n, v);
      return ok(undefined);
    },
    readNodeKey: async () => (keyState === "key_missing" ? bad("Ключ узла отсутствует.", "key_missing") : ok(nodeKey)),
    writeNodeKey: async (m) => {
      if (m === "") return bad("Пустой материал ключа.", "invalid_request");
      nodeKey = m;
      return ok(undefined);
    },
  };
}
