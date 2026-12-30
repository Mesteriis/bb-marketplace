import type { AdapterResult } from "./errors.ts";

export interface CliCommandDefinition {
  readonly name: string;
  /** Обязательно: без `usage` хост бросает при регистрации (зонд T009 §3.3 п.7). */
  readonly usage: string;
  readonly run: (args: readonly string[]) => Promise<string>;
}

export interface CliPort {
  registerCommands(commands: readonly CliCommandDefinition[]): AdapterResult<{ readonly dispose: () => void }>;
}
