import { z } from "zod";

export interface ChangeBudget {
  readonly maxFiles: number;
  readonly maxLines: number;
  readonly protectedPaths: readonly string[];
}

const QUALITY_GUARD_PATH = ".bb/quality-guard.json";
export const IMPERIUM_QUALITY_PATH = ".bb/imperium-quality.json";
export const DEFAULT_CHANGE_BUDGET: ChangeBudget = {
  maxFiles: 16, maxLines: 900, protectedPaths: [QUALITY_GUARD_PATH, IMPERIUM_QUALITY_PATH],
};

/** Сохранённое прежнее умолчание получает новую защиту без изменения версии конвейера. */
export function withCurrentDefaultProtection(budget: ChangeBudget): ChangeBudget {
  return budget.protectedPaths.length === 1 && budget.protectedPaths[0] === QUALITY_GUARD_PATH
    ? { ...budget, protectedPaths: DEFAULT_CHANGE_BUDGET.protectedPaths }
    : budget;
}

/** Относительный путь Git или каталог с завершающим «/». */
export function scopePath(path: string): boolean {
  const name = path.replace(/\/$/, "");
  if (name.trim() !== name || /^[A-Za-z]:/.test(path) || /[\\*?\[\]{}\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return false;
  return name.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

export const SCOPE_PATH_HINT = "Укажите файл или каталог без звёздочек.";

export const ScopePaths = z.array(z.string().max(512).refine(scopePath, SCOPE_PATH_HINT)).max(32)
  .refine((paths) => paths.join("\n").length <= 2_000);

export interface ScopeProtection {
  readonly protectedPaths: readonly string[];
  readonly allowedPaths: readonly string[];
}

export interface ScopeFile {
  readonly path: string;
  readonly previous: string | null;
  readonly lines: number | null;
  readonly kind: "source" | "test" | "lock" | "generated" | "binary" | "link";
}
