import { z } from "zod";
import { secretPath } from "../../context/sensitive/scan.ts";
import { MAX_PARTS, PART_LINES, type ExcludedFile, type Inventory, type InventoryFile, type Part } from "../../domain/introduction.ts";
import { KEY_CHARS, PLAN_LIMITS, type PlanParse, type PlanRejection } from "../../domain/pipeline-plan.ts";
import type { StageFile } from "./plans.ts";

const Path = z.string().min(1);
const PartSchema = z.strictObject({
  key: z.string().regex(new RegExp(`^[a-z0-9][a-z0-9_-]{0,${KEY_CHARS - 1}}$`)).refine(value => value !== "whole"),
  title: z.string().trim().min(1).max(PLAN_LIMITS.title),
  paths: z.array(Path).min(1),
});
// Двоичное, секретное и слишком большое определяет код: агент так текстовый файл не спрячет.
const Excluded = z.strictObject({ path: Path, reason: z.enum(["generated", "vendored", "beyond_limit"]) });
const Split = z.strictObject({ parts: z.array(PartSchema), excluded: z.array(Excluded) });
type Layout = z.infer<typeof Split>;

type Location =
  | { readonly group: "part"; readonly key: string }
  | { readonly group: "excluded"; readonly reason: ExcludedFile["reason"] };

function locations({ parts, excluded }: Layout): Map<string, Location> | PlanRejection {
  const found = new Map<string, Location>();
  const repeated = new Set<string>();
  const put = (path: string, value: Location) => {
    if (found.has(path)) repeated.add(path);
    else found.set(path, value);
  };
  const keys = new Set<string>();
  for (const { key, paths } of parts) {
    if (keys.has(key)) return { ok: false, code: "duplicate_key", key };
    keys.add(key);
    for (const path of paths) put(path, { group: "part", key });
  }
  for (const { path, reason } of excluded) put(path, { group: "excluded", reason });
  return repeated.size === 0 ? found : { ok: false, code: "shape", detail: show("Повторены пути", [...repeated]) };
}

const show = (title: string, rows: readonly string[]): string => `${title} (${rows.length}): ${JSON.stringify(rows).slice(0, 900)}.`;

function select(path: string, locations: Map<string, Location>, matched: Set<string>): Location | undefined {
  let nearest: Location | undefined;
  // От точного файла к предкам. Отмечаем и перекрытые правила: пути этих папок действительно существуют.
  const look = (key: string) => {
    const found = locations.get(key);
    if (found !== undefined) matched.add(key);
    nearest ??= found;
  };
  look(path);
  const slash = path.lastIndexOf("/");
  if (slash < 0) look("./");
  for (let at = slash; at >= 0; at = path.lastIndexOf("/", at - 1)) {
    look(path.slice(0, at + 1));
    if (at === 0) break;
  }
  return nearest;
}

function autoExclude({ kind, lines, path }: InventoryFile): ExcludedFile["reason"] | undefined {
  if (kind === "submodule") return "vendored";
  if (kind !== "text" || secretPath(path)) return "binary";
  if (lines > PART_LINES) return "too_large";
  return undefined;
}

function missingFolders(files: readonly InventoryFile[]): string {
  const groups = new Map<string, { count: number; lines: number }>();
  for (const { path, lines } of files) {
    const slash = path.lastIndexOf("/");
    const folder = slash < 0 ? "./" : path.slice(0, slash + 1);
    const group = groups.get(folder) ?? { count: 0, lines: 0 };
    group.count++;
    group.lines += lines;
    groups.set(folder, group);
  }
  const lines = [...groups].map(([folder, { count, lines }]) => `${JSON.stringify(folder)} — файлов — ${count}, строк — ${lines}`);
  const summary = lines.join(", ");
  return `Пропущены файлы (${files.length}): ${summary.length <= 900 ? summary : summary.slice(0, 900) + "…"}.`;
}

interface Expanded {
  readonly parts: readonly Part[];
  readonly excluded: readonly ExcludedFile[];
}

function expand(layout: Layout, files: readonly InventoryFile[]): Expanded | PlanRejection {
  const rules = locations(layout);
  if (!(rules instanceof Map)) return rules;
  const matched = new Set<string>(rules.has("./") ? ["./"] : []);
  const parts = layout.parts.map(({ key, title }) => ({ key, title, paths: [] as string[], lines: 0 }));
  const byKey = new Map(parts.map(part => [part.key, part]));
  const excluded: ExcludedFile[] = [];
  const automatic: ExcludedFile[] = [];
  const missing: InventoryFile[] = [];
  for (const file of files) {
    const location = select(file.path, rules, matched);
    const reason = autoExclude(file);
    if (reason !== undefined) automatic.push({ path: file.path, reason });
    else if (location?.group === "excluded") excluded.push({ path: file.path, reason: location.reason });
    else if (location?.group === "part") {
      const part = byKey.get(location.key)!;
      part.paths.push(file.path);
      part.lines += file.lines;
    } else missing.push(file);
  }
  const oversized = parts.flatMap(({ key, lines }, index) => lines > PART_LINES || index >= MAX_PARTS ? [key] : []);
  const details = [
    ...(missing.length ? [missingFolders(missing)] : []),
    ...(oversized.length ? [show("Превышен размер или предел частей", oversized)] : []),
    ...(matched.size !== rules.size ? ["Указанная папка или файл отсутствует в закреплённом коммите."] : []),
  ];
  if (details.length) return { ok: false, code: "shape", detail: details.join(" ") };
  return { parts: parts.filter(({ paths }) => paths.length > 0), excluded: [...excluded, ...automatic] };
}

export function parseIntroductionPlan(file: StageFile, inventory: Inventory, maxCards: number): PlanParse {
  if (file.kind !== "text") return { ok: false, code: file.kind };
  let input: unknown;
  try { input = JSON.parse(file.text); } catch { return { ok: false, code: "not_json" }; }
  const plan = Split.safeParse(input);
  if (!plan.success) return { ok: false, code: "shape", detail: "Нужны parts и excluded по формату разметки." };
  if (plan.data.parts.length > maxCards && plan.data.parts.length <= MAX_PARTS) {
    return { ok: false, code: "too_many", detail: `Допустимо частей: ${maxCards}.` };
  }
  const expanded = expand(plan.data, inventory.files);
  if ("ok" in expanded) return expanded;
  return { ok: true, excluded: expanded.excluded,
    cards: expanded.parts.map(({ key, title, paths }) => ({ key, title, paths, what: "", role: null, label: null, after: [], commands: [] })) };
}

export const introductionPlanFormat = [
  'Сдай JSON: {"parts":[{"key":"app","title":"Приложение","paths":["src/","./"]}],"excluded":[{"path":"src/vendor/","reason":"vendored"}]}.',
  "Указывай папки с / на конце или точные пути файлов. ./ означает только файлы прямо в корне. Действует самое длинное совпадение; один путь нельзя указывать дважды.",
  `Не более ${MAX_PARTS} частей и ${PART_LINES} строк на часть после разворота папок. Имена сохраняй с пробелами и переводами строки.`,
  "Ключ части — до 64 знаков, первая буква латинская строчная или цифра, дальше также - и _. Ключ whole зарезервирован.",
  "Причины ручного исключения: generated, vendored, beyond_limit. Двоичные файлы, ссылки, подмодули, секретные пути и файлы больше предела код исключит сам.",
].join("\n");
