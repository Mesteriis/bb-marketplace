import type { CheckDigest } from "./check-digest.ts";

// В общем формате это служебный элемент сводки, а не имя упавшего теста.
export const CHECK_OUTPUT_APPENDIX = "Ещё в выводе:";
// Начало итога для поручения, когда код выхода и сводка расходятся.
export const CHECK_MISMATCH_MARK = "⚠ ";

export function reportsFailedChecks(digest: CheckDigest | undefined): boolean {
  return digest !== undefined && ((digest.failed ?? 0) > 0 || digest.hidden > 0 || digest.more.length > 0
    || digest.failures.some(({ name }) => name !== CHECK_OUTPUT_APPENDIX));
}
