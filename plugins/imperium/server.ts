// Империум — серверный вход BB.
//
// Корень композиции: только перечисляет регистрации пакетов из
// src/composition/<пакет>.ts, по одной строке на пакет. Логики здесь нет.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Registration = (bb: BbPluginApi) => void | Promise<void>;

// Пока ни один пакет не подключён; строки добавляются по мере приёмки пакетов.
const registrations: readonly Registration[] = [];

export default async function plugin(bb: BbPluginApi): Promise<void> {
  for (const register of registrations) await register(bb);
}
