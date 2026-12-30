// Композиция Rust-ядра (PR-04): первая регистрация плагина. Только связывает загрузчик с владельцем экземпляра; остальные
// регистрации получают готовое ядро и подаются данными из server.ts.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createRustCore } from "../adapters/bb/rust-core.ts";
import { registerRustCore } from "../adapters/bb/rust-registration.ts";

/** Регистрация пакета: получает только вызов запущенного ядра (D536). Жизнью экземпляра не управляет. */
export type CoreRegistration = (bb: BbPluginApi, core: Pick<ReturnType<typeof createRustCore>, "call">) => void | Promise<void>;

export const composeRustCore = (bb: BbPluginApi, registrations: readonly CoreRegistration[]): Promise<void> =>
  registerRustCore(bb, createRustCore, registrations);
