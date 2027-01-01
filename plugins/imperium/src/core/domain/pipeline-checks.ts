export const CODE_LANGUAGES = ["typescript", "javascript", "go", "python", "rust", "java", "kotlin", "swift",
  "c", "cpp", "csharp", "ruby", "php", "shell"] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];
export type QualityCodeLanguage = CodeLanguage | "other";

export interface QualityStep {
  readonly kind: "quality";
  readonly mode: "observe" | "no-regression" | "strict";
  readonly limits: {
    readonly complexity: number | null;
    readonly functionLines: number | null;
    readonly fileLines: number | null;
  };
  readonly byLanguage: Readonly<Record<string, { readonly complexity?: number }>>;
}

/** Порядок исполнения сохраняет индексы закреплённой версии и оценок плана. */
export function verificationOrder(steps: readonly { readonly kind: string }[]): number[] {
  const order = steps.map((_, index) => index);
  const quality = steps.findIndex(({ kind }) => kind === "quality");
  const commands = steps.findIndex(({ kind }) => kind === "commands");
  if (commands >= 0 && quality > commands) {
    order.splice(quality, 1);
    order.splice(commands, 0, quality);
  }
  return order;
}

/** К вливаемой вершине привязаны качество и последний шаг команд. */
export function headBoundSteps(steps: readonly { readonly kind: string }[]): number[] {
  const kinds = steps.map((step) => step.kind);
  const last = kinds.lastIndexOf("commands");
  return kinds.flatMap((kind, index) => (kind === "quality" || index === last ? [index] : []));
}
