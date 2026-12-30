// Пробный перенос (P8-05, R23-05): что из обновления донора касается импортированных путей и наших патчей, проверки
// языка, прав, данных и автономности по добавленным строкам и отчёт. Проверки — механические признаки, не замена ревью.
import { upstreamFail, upstreamOk, type ComponentInput, type UpstreamResult } from "./component.ts";

export type ChangeKind = "real" | "synthetic";

/** Почему источник не смог отдать содержимое файла: двоичный, имя не передать без потерь, разбор не сошёлся. */
export type Unread = "binary" | "unsafe_name" | "unparsed";
export type NotInspected = Unread | "unsupported_kind" | "outside_import";

export interface ChangedFile {
  readonly path: string;
  readonly status: "A" | "M" | "D";
  readonly added: readonly string[];
  readonly unread?: Unread;
}

export interface Update {
  readonly commitId: string;
  /** `synthetic` — явно обозначенное тестовое изменение в локальной копии донора. */
  readonly kind: ChangeKind;
  readonly files: readonly ChangedFile[];
  readonly licenseHash: string | null;
}

export interface Comparison {
  readonly applicable: string[];
  readonly ignored: string[];
  readonly patched: string[];
  readonly licenseChanged: boolean;
  readonly dependencies: string[];
  readonly migrations: string[];
}

export const isImported = (component: ComponentInput, path: string): boolean =>
  component.importedPaths.some((root) => path === root || path.startsWith(`${root}/`));

const MANIFESTS: readonly string[] = ["package.json", "package-lock.json", "Cargo.toml", "Cargo.lock"];

export function compareUpdate(component: ComponentInput, update: Update, ourPatched: readonly string[]): Comparison {
  const paths = update.files.map((file) => file.path);
  const applicable = paths.filter((path) => isImported(component, path));
  return {
    applicable,
    ignored: paths.filter((path) => !isImported(component, path)),
    patched: applicable.filter((path) => ourPatched.includes(path)),
    licenseChanged: update.licenseHash !== (component.license?.fileHash ?? null),
    dependencies: paths.filter((path) => MANIFESTS.includes(path.slice(path.lastIndexOf("/") + 1))),
    migrations: paths.filter((path) => path.split("/").some((part) => part.includes("migration"))),
  };
}

export const CHECKS = ["language", "rights", "data", "autonomy"] as const;
export type CheckName = (typeof CHECKS)[number];

export interface Finding {
  readonly check: CheckName;
  readonly path: string;
  /** Номер среди добавленных строк файла, с единицы. */
  readonly line: number;
}

// Закрытый перечень проверяемых видов: всё прочее — «не проверено».
const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// Литералы без повторов, кроме `\s*` между разными знаками: каждая строка разбирается одним способом.
const DATA = /better-sqlite3|node:sqlite|bun:sqlite|\bsql\.js\b|\bsqlite3\b|\bnew Database\s*\(/;
const AUTONOMY = /\bfetch\s*\(|\bnode:https?\b|\bbb\.rpc\b|\bplugin_rpc\b|\.bb-machines/;
const RIGHTS = /\bregister(?:Tool|Cli|Rpc|AgentTool|HttpRoute)\b|\bbb\.agents\b|\bchild_process\b|\beval\s*\(|\bnew Function\b/;
// Тело строки не содержит кавычек, поэтому поиск не возвращается назад.
const LABEL = /\b(?:label|title|message|description|placeholder)\s*[:=]\s*(?:\{\s*)?(["'`])([^"'`]*)\1/g;

const foreignText = (line: string): boolean =>
  [...line.matchAll(LABEL)].some((match) => /[A-Za-z]{2}/.test(match[2] as string) && !/[А-Яа-яЁё]/.test(match[2] as string));

const RULES: Readonly<Record<CheckName, (line: string) => boolean>> = {
  language: foreignText,
  rights: (line) => RIGHTS.test(line),
  data: (line) => DATA.test(line),
  autonomy: (line) => AUTONOMY.test(line),
};

function fileFindings(file: ChangedFile): Finding[] {
  return file.added.flatMap((text, i) => CHECKS.filter((check) => RULES[check](text)).map((check) => ({ check, path: file.path, line: i + 1 })));
}

export function checkAdded(files: readonly ChangedFile[]): Finding[] {
  return files.filter((file) => CODE.test(file.path)).flatMap(fileFindings);
}

export interface Skipped {
  readonly path: string;
  readonly reason: NotInspected;
}

function skipReason(component: ComponentInput, file: ChangedFile): NotInspected | null {
  if (!isImported(component, file.path)) return "outside_import";
  return file.unread ?? (CODE.test(file.path) ? null : "unsupported_kind");
}

export interface PortInput {
  readonly component: ComponentInput;
  readonly update: Update;
  readonly patched: readonly string[];
  /** Что действительно наложилось в изолированной копии. */
  readonly applied: { readonly ok: boolean; readonly files: readonly string[] };
  /** Текст `THIRD_PARTY_NOTICES.md` копии после переноса. */
  readonly notices: string;
}

export type PortFailure = "nothing_applicable" | "not_applied" | "check_failed" | "license_changed" | "license_notice_missing";

export interface PortReport {
  readonly componentId: string;
  readonly commitId: string;
  readonly kind: ChangeKind;
  /** `passed` — только когда проверен каждый файл изменения и ничего не найдено. */
  readonly status: "passed" | "failed" | "not_inspected";
  readonly applied: readonly string[];
  readonly comparison: Comparison;
  readonly checks: Readonly<Record<CheckName, "passed" | "failed" | "not_inspected">>;
  readonly findings: readonly Finding[];
  readonly reasons: readonly PortFailure[];
  readonly notInspected: readonly Skipped[];
}

/** Лицензия сохранена: уведомления называют источник, SPDX и хэш файла лицензии. */
function noticeKept(component: ComponentInput, notices: string): boolean {
  const { license } = component;
  return license !== null && [component.sourceUrl, license.spdx, license.fileHash].every((part) => notices.includes(part));
}

export function portReport(input: PortInput): UpstreamResult<PortReport> {
  const { component, update, applied } = input;
  if (component.variant === "clean_room") return upstreamFail("upstream_clean_room_port");
  const comparison = compareUpdate(component, update, input.patched);
  const findings = checkAdded(update.files.filter((file) => isImported(component, file.path)));
  const notInspected = update.files.flatMap((file) => {
    const reason = skipReason(component, file);
    return reason === null ? [] : [{ path: file.path, reason }];
  });
  const clean = notInspected.length === 0 ? "passed" : "not_inspected";
  const verdict = (name: CheckName) => (findings.some((f) => f.check === name) ? "failed" : clean);
  const failures: ReadonlyArray<readonly [PortFailure, boolean]> = [
    ["nothing_applicable", comparison.applicable.length === 0],
    // Накладывать было нечего, если у всех переносимых файлов имя непередаваемо: это «не проверено».
    ["not_applied", !applied.ok && update.files.some((file) => file.unread !== "unsafe_name" && isImported(component, file.path))],
    ["check_failed", findings.length > 0],
    ["license_changed", comparison.licenseChanged],
    ["license_notice_missing", !noticeKept(component, input.notices)],
  ];
  const reasons = failures.filter(([, failed]) => failed).map(([reason]) => reason);
  return upstreamOk({
    componentId: component.id, commitId: update.commitId, kind: update.kind, status: reasons.length === 0 ? clean : "failed",
    applied: applied.files, comparison, findings, reasons, notInspected,
    checks: { language: verdict("language"), rights: verdict("rights"), data: verdict("data"), autonomy: verdict("autonomy") },
  });
}
