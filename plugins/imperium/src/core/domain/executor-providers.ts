// Каналы, где BB привязывает вызов инструмента к сессии треда (ADR-0011, D1300).
export const ATTESTABLE_PROVIDERS = ["claude-code", "codex"] as const;
export type AttestableProvider = typeof ATTESTABLE_PROVIDERS[number];

export const canAttestProvider = (provider: string): provider is AttestableProvider =>
  ATTESTABLE_PROVIDERS.some((id) => id === provider);

export const allowsExecutor = (provider: string, allowed: readonly string[]): boolean =>
  canAttestProvider(provider) && allowed.includes(provider);
