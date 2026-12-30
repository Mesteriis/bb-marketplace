import type { QualityStep } from "../../core/domain/pipeline-checks.ts";
import type { Stage } from "../pipeline/port.ts";

export function toggleQuality(verify: Stage["verify"], enabled: boolean): Stage["verify"] {
  if (!enabled) return verify.filter(v => v.kind !== "quality");
  const next = verify.slice();
  next.splice(next[0]?.kind === "commands" ? 1 : 0, 0, {
    kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 },
    byLanguage: { go: { complexity: 15 } },
  });
  return next;
}

export function qualityPayload({kind, mode, limits, byLanguage}: QualityStep) {
  return { kind, mode, limits: {
    complexity: limits.complexity, function_lines: limits.functionLines, file_lines: limits.fileLines,
  }, by_language: byLanguage };
}

export const bounds = { complexity: [1,100], functionLines: [10,2000], fileLines: [50,20000] } as const;

export function invalid(key: keyof typeof bounds, value: number | null) {
  const [min,max] = bounds[key];
  return value !== null && (!Number.isInteger(value) || value < min || value > max);
}

export function invalidQuality(step: Stage["verify"][number]) {
  if (step.kind !== "quality") return false;
  return (Object.keys(bounds) as (keyof typeof bounds)[]).some(k => invalid(k, step.limits[k])) ||
    Object.values(step.byLanguage).some(v => invalid("complexity", v.complexity ?? null));
}
