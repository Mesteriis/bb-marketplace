// Владение экземпляром Rust-ядра при загрузке плагина (PR-04, D477, ADR-0013 §5.1). Адаптер получает фабрику от композиции
// и владеет только тем, что она создала. Хук освобождения регистрируется до первого `await`; BB выполняет хуки в обратном
// порядке (SDK 0.6.255, `onDispose`), поэтому ядро освобождается после ресурсов следующих регистраций при выгрузке.
// При сбое загрузки экземпляр завершается сразу, наружу идёт исходная ошибка. Загрузчик здесь не импортируется.
// Следующие регистрации получают не экземпляр, а объект с единственным свойством `call` (D536): запустить ядро заново
// либо освободить его потребитель не может.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Всё, чем управляет владелец: запуск, завершение жизни обёртки и вызов, который он отдаёт дальше. */
export interface OwnedCore {
  start(): Promise<void>;
  dispose(): void;
  call(...args: never[]): unknown;
}

export async function registerRustCore<Bb extends Pick<BbPluginApi, "onDispose">, Core extends OwnedCore>(
  bb: Bb,
  create: () => Core,
  registrations: readonly ((bb: Bb, core: Pick<Core, "call">) => void | Promise<void>)[],
): Promise<void> {
  const core = create();
  let kept = false;
  try {
    bb.onDispose(() => core.dispose());
    await core.start();
    const caller: Pick<Core, "call"> = Object.freeze({ call: core.call.bind(core) as Core["call"] });
    for (const register of registrations) await register(bb, caller);
    kept = true;
  } finally {
    if (!kept) core.dispose();
  }
}
