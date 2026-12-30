// P3D-10: данные пуска попытки. Функции над транзакцией здесь не объявляются (рёбер `ports → storage` нет): их тип
// называет реализация в оркестрации, а подаёт композиция.
import type { ExecutionState } from "../domain/index.ts";

/** Состояния, в которых попытка занимает место предела одновременных попыток; читают пуск и настройки состава (P3B-15). */
export const OCCUPIED_ATTEMPT_STATES: readonly ExecutionState[] = [
  "queued", "dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown",
];

/** Что прочитано у хоста до команды. `null` — источник не ответил; это не то же, что пустой список. */
export interface LaunchObservations {
  readonly hostId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly models: readonly string[] | null;
  readonly executablePresent: boolean | null;
  /** Записи каталога навыков хоста; форму проверяет сборка конфигурации. Прочитаны только привязанные к ревизии. */
  readonly catalog: readonly unknown[] | null;
  /** Ссылки ревизии на привязки, для которых читался каталог; нет поля — ревизия без навыков. */
  readonly skillRefs?: readonly string[];
  /** Прежний тред задачи, из-за которого пуска нет; нет поля — мешать нечему (T1552). */
  readonly previousThread?: PreviousBlock;
}

/** `alive` — тред ещё может работать, `refused` — и BB отверг его остановку, `unread` — хост его не отдаёт. */
export interface PreviousBlock {
  readonly state: "alive" | "refused" | "unread";
  readonly thread: string;
  readonly activity?: "stopping" | "background";
}
