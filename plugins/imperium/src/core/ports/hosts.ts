import type { AdapterResult, CallOptions } from "./errors.ts";

export interface HostSummary {
  readonly id: string;
  readonly name: string;
  /** C-PORTS-1 1.3 (P3C-05): семейство ОС по данным хоста; `null` — хост ОС не сообщил. Архитектуры в типах SDK 0.6.255 нет, поле не вводится. */
  readonly osFamily: "linux" | "macos" | "windows" | "other" | null;
  /** C-PORTS-1 1.3: машина на связи сейчас (`status = connected`). */
  readonly connected: boolean;
}

export interface HostsPort {
  listHosts(options?: CallOptions): Promise<AdapterResult<readonly HostSummary[]>>;
}
