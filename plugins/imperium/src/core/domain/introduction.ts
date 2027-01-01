// Знакомство с существующим проектом: общие типы конвейера «existing-project».

/** Файл закреплённого коммита. Содержимое символической ссылки не читается. */
export interface InventoryFile {
  readonly path: string;
  readonly lines: number;
  readonly bytes: number;
  readonly kind: "text" | "binary" | "symlink" | "submodule";
}

export interface Inventory {
  readonly commit: string;
  readonly files: readonly InventoryFile[];
  /** В рабочей папке есть незакоммиченное: в знакомство оно не попадает. */
  readonly dirty: boolean;
}

/** Часть проекта, которую целиком читает один агент. */
export interface Part {
  readonly key: string;
  readonly title: string;
  readonly paths: readonly string[];
}

/** Что владелец оставил включённым; коммит закрепляется при пуске. */
export interface IntroductionOptions {
  readonly bindingId?: string;
  readonly sourceKey?: string;
  readonly refresh?: true;
  readonly scheme?: boolean;
  readonly map: boolean;
  readonly review: boolean;
  readonly commit: string;
}

/** Действующая разметка и снимок, с которыми закрывается заявка. */
export interface IntroductionRecordInput {
  readonly runId: string;
  readonly projectId: string;
  readonly options: IntroductionOptions;
  readonly planRound: number;
  readonly now: number;
  readonly by: string;
}

export const INTRODUCTION_PIPELINE = "existing-project";
export const INTRODUCTION_BINDING_LOST = "introduction_binding_lost";
export const PART_LINES = 12_000;
export const MAX_PARTS = 40;

export type InventoryAnswer =
  | { readonly ok: true; readonly value: Inventory }
  | { readonly ok: false; readonly code: "no_commits" | "git_unavailable" | "too_many_files" };

export interface IntroductionFlags {
  readonly scheme?: boolean;
  readonly map: boolean;
  readonly review: boolean;
}

/** Прикидка по тексту: один проход карты и два прохода ревью с перепроверкой. */
export function estimateTokens(files: readonly InventoryFile[], { map, review }: IntroductionFlags): number | null {
  const passes = Number(map) + 2 * Number(review);
  if (passes === 0) return 0;
  const bytes = files.reduce((total, file) => total + (file.kind === "text" ? file.bytes : 0), 0);
  return bytes === 0 ? null : Math.ceil(bytes * passes / 4);
}

export type IntroductionPreview =
  | { readonly ok: true; readonly dirty: boolean; readonly files: number; readonly lines: number; readonly tokens: number | null }
  | Extract<InventoryAnswer, { ok: false }>;

export const MAX_WISH_LINES = 50;
export const MAX_WISH_LENGTH = 16_000;

export function wishLines(wishes: readonly string[]): string[] {
  return wishes.flatMap((wish) => wish.split(/\r\n|\n|\r/)).map((wish) => wish.trim());
}

type WishLimit =
  | { readonly code: "invalid_payload"; readonly params: { readonly field: "wishes"; readonly max: number } }
  | { readonly code: "text_too_large"; readonly params: { readonly field: "wishes"; readonly max: number; readonly line: number } };

export function wishLimit(lines: readonly string[]): WishLimit | undefined {
  if (lines.length > MAX_WISH_LINES) return { code: "invalid_payload", params: { field: "wishes", max: MAX_WISH_LINES } };
  const index = lines.findIndex((line) => [...line].length > MAX_WISH_LENGTH);
  if (index >= 0) return { code: "text_too_large", params: { field: "wishes", max: MAX_WISH_LENGTH, line: index + 1 } };
  return undefined;
}

export interface ExcludedFile {
  readonly path: string;
  readonly reason: "generated" | "vendored" | "binary" | "too_large" | "beyond_limit";
}

export const isIntroduction = ({ stages }: { readonly stages: readonly { readonly kind: string; readonly decision?: string }[] }): boolean =>
  stages.some(stage => stage.kind === "owner" && stage.decision === "existing-project");

type PartCheck = { readonly ok: true } |
  { readonly ok: false; readonly missing: string[]; readonly repeated: string[]; readonly oversized: string[] };

/** Сравниваем имена как есть. Пробелы и переводы строки в путях Git значимы. */
export function checkParts(parts: readonly Part[], excluded: readonly ExcludedFile[], files: readonly InventoryFile[]): PartCheck {
  const inventory = new Map(files.map(file => [file.path, file.lines]));
  const covered = new Set<string>();
  const repeated = new Set<string>();
  const missing = new Set<string>();
  const oversized: string[] = [];
  function see(path: string): number {
    if (covered.has(path)) repeated.add(path);
    covered.add(path);
    const lines = inventory.get(path);
    if (lines === undefined) missing.add(path);
    return lines ?? 0;
  }
  for (const [index, part] of parts.entries()) {
    const lines = part.paths.reduce((sum, path) => sum + see(path), 0);
    if (index >= MAX_PARTS || lines > PART_LINES) oversized.push(part.key);
  }
  for (const { path } of excluded) see(path);
  for (const { path } of files) if (!covered.has(path)) missing.add(path);
  if (missing.size === 0 && repeated.size === 0 && oversized.length === 0) return { ok: true };
  return { ok: false, missing: [...missing], repeated: [...repeated], oversized };
}

export function skippedStages(version: Parameters<typeof isIntroduction>[0], options: IntroductionOptions): ReadonlySet<string> {
  const skipped = new Set<string>();
  if (isIntroduction(version)) {
    if (options.refresh) for (const stage of ["ex-split", "ex-map"]) skipped.add(stage);
    if (!options.map) for (const stage of ["ex-read", "ex-map"]) skipped.add(stage);
    if (!options.map || !options.scheme || options.refresh) skipped.add("ex-scheme");
    if (!options.review) for (const stage of ["ex-review", "ex-recheck", "ex-merge"]) skipped.add(stage);
  }
  return skipped;
}

export class IntroductionStartError extends Error {
  constructor(readonly code: "inventory_too_large" | "introduction_unavailable") { super(code); }
}
