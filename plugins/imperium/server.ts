// Империум — серверный вход BB.
//
// Корень композиции: только перечисляет регистрации пакетов из
// src/composition/<пакет>.ts, по одной строке на пакет. Логики здесь нет.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { graphCore } from "./src/composition/graph-core.ts";
import { composeRegistrations } from "./src/composition/registrations.ts";
import { registerImperium } from "./src/composition/root.ts";
import { composeRustCore, type CoreRegistration } from "./src/composition/rust-core.ts";

// Пакеты, которым нужно ядро Rust, подключаются строками этого списка (PR-04).
const coreRegistrations: readonly CoreRegistration[] = [graphCore.connect];

// Две независимые регистрации по порядку: ядро — первой, чтобы при выгрузке освободиться последней; затем корень
// Империума (P3D-01c): участки пакетов добавляются в нём, а не здесь.
const registrations = [
  { name: "rust-core", register: (bb: BbPluginApi) => composeRustCore(bb, coreRegistrations) },
  { name: "imperium", register: registerImperium },
];

export default async function plugin(bb: BbPluginApi): Promise<void> {
  await composeRegistrations(bb, registrations);
}
