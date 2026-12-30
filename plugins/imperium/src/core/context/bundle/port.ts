// Порт модуля context для planning и orchestration (P7-01, ruling T1131 п. 2): сборка, устаревание, допуск попытки.
// Запись в БД не входит: хранение — карточка P7-01b.
import { buildBundle } from "./build.ts";
import type { BuildRequest, Bundle } from "./build.ts";
import type { Result } from "./items.ts";
import { evaluateAttemptStart, markStale } from "./stale.ts";
import type { AttemptStartDecision, ContractChange, MarkStaleResult } from "./stale.ts";

export interface ContextPort {
  buildBundle(request: BuildRequest): Result<Bundle>;
  markStale(bundles: readonly Bundle[], change: ContractChange): MarkStaleResult;
  evaluateAttemptStart(bundle: Bundle, options: { acknowledgedStale: boolean }): AttemptStartDecision;
}

export const contextPort: ContextPort = { buildBundle, markStale, evaluateAttemptStart };
