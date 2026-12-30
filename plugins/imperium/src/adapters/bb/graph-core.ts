// Ядро графа зависимостей для Империума (К6, T1575): загружает его своя регистрация `server.ts`, участки берут порт отсюда.
// Не загружено — вызов бросает, и правила графа отвечают временным отказом `core_unavailable`.
import type { RustCorePort } from "../../core/domain/dependencies.ts";
import type { QualityCore } from "../../core/ports/pipeline-quality.ts";

/** Только вызов загруженного ядра; сам загрузчик виден одной регистрации (D536). */
interface LoadedCore {
  call(op: string, payload?: never): unknown;
}

export function createGraphCoreSlot() {
  let loaded: LoadedCore | undefined;
  const port: RustCorePort = { call: (op, payload) => loaded!.call(op, payload as never) };
  const quality: QualityCore = { call: (op, payload) => loaded!.call(op, payload as never) };
  return { port, quality, connect: (_bb: unknown, core: LoadedCore): void => void (loaded = core) };
}
