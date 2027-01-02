import type { EvidenceLevel } from "../domain/live.ts";

// T1576 T2: только закреплённый план, по которому создан предмет проверки. Читатель T1 отдаёт undefined без этой связи.
export interface TestRequirements {
  readonly plan: { readonly taskId: string; readonly round: number; readonly head: string };
  readonly path: string;
  readonly covers: readonly string[];
  readonly levels?: readonly { readonly id: string; readonly level: EvidenceLevel }[];
  /** Другие позиции по тем же номерам. included — их вклад уже есть в основании этой работы. */
  readonly related: readonly { readonly id: string; readonly key: string; readonly included: boolean }[];
}

export type ReadTestRequirements<Reader> = (reader: Reader, subjectTaskId: string) => TestRequirements | undefined;

/** Факты из карточки и закреплённого шага. Без назначенного шага тестировщика сведений нет. */
export type ReadTesterSubject<Reader> = (reader: Reader, verifyTaskId: string, subjectTaskId: string) => {
  readonly runId: string;
  readonly round: number;
  readonly head: string | null;
  readonly commands: readonly string[];
  readonly requirements: TestRequirements | undefined;
} | undefined;
