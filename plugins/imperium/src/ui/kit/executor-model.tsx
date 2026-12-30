import { canAttestProvider, type AttestableProvider } from "../../core/domain/executor-providers.ts";

export const canReport = canAttestProvider;

const NAMES: Readonly<Record<AttestableProvider, string>> = { "claude-code": "Claude Code", codex: "Codex" };
export const executorProviderName = (id: string): string => canReport(id) ? NAMES[id] : id;
