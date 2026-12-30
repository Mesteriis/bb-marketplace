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

/** К вливаемой вершине привязаны качество и последний шаг команд. */
export function headBoundSteps(steps: readonly { readonly kind: string }[]): number[] {
  const kinds = steps.map((step) => step.kind);
  const last = kinds.lastIndexOf("commands");
  return kinds.flatMap((kind, index) => (kind === "quality" || index === last ? [index] : []));
}
