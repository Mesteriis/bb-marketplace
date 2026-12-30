export interface LayerFinding {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly target: string;
  readonly typeOnly: boolean;
  readonly from: string;
  readonly to: string;
  readonly unknownBase?: true;
}

export const layerFindingText = (path: string, line: number, edge: Pick<LayerFinding, "target" | "typeOnly" | "from" | "to">): string =>
  `${path}:${line} — ${edge.from} → ${edge.to}: ${edge.target}${edge.typeOnly ? " (только типы)" : ""}`;

export const LAYER_LIMITS = {
  import_not_literal: "нелитеральный импорт",
  architecture_transitive_not_checked: "транзитивные цепочки не проверяются",
  architecture_aliases_not_checked: "псевдонимы из tsconfig не проверяются",
  architecture_require_binding_not_checked: "переопределение require не проверяется",
  import_unresolved: "относительный импорт не найден в снимке",
} as const;

export const layerInformational = (reason: string): boolean => Object.hasOwn(LAYER_LIMITS, reason);
