import type { AdapterResult, CallOptions } from "./errors.ts";

export interface ProviderSummary {
  readonly id: string;
  /** Флаг хоста. НЕ означает «запуск возможен» (зонд T009 §3.3 п.6). */
  readonly reportedAvailable: boolean;
}

export interface ProvidersPort {
  listProviders(options?: CallOptions): Promise<AdapterResult<readonly ProviderSummary[]>>;
  listModels(providerId: string, options?: CallOptions): Promise<AdapterResult<readonly string[]>>;
  /**
   * C-PORTS-1 1.3 (P3C-05): проверка `executable_present` — установлен ли исполняемый файл провайдера на машине (`hostId`; `null` — сервер плагина).
   * Только чтение, ничего не запускает. `true` не доказывает, что модель исполняется (T009 §3.3 п.6).
   */
  checkExecutablePresent(providerId: string, hostId: string | null, options?: CallOptions): Promise<AdapterResult<boolean>>;
}
