import { performanceFindingText, performanceSummaryText } from "../../domain/quality-performance.ts";
import { LAYER_LIMITS, layerFindingText } from "../../domain/quality-layers.ts";
import { translationFindingText } from "../../domain/quality-i18n.ts";
import { blocksMeasurement, unmeasuredLabel, type QualityFinding, type QualityReport, type ReportMetric, type ReportReason } from "../../domain/quality-report.ts";
import { qualityProfileOf, sampleQualityProfiles } from "../../domain/quality-report-limits.ts";
import { blockedFindings, readQuality, type QualityCheckKey } from "../../storage/pipeline-quality.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { PipelineCard, PipelineVersion, WorkStage } from "./types.ts";

const LABELS: Record<ReportMetric, string> = {
  complexity: "сложность", function_lines: "длина функции", file_lines: "строк в файле",
  i18n: "переводы", layers: "слои импортов", performance: "производительность", gofmt: "форматирование Go", govet: "замечаний go vet", policy_changed: "изменена политика качества",
};
const WHY: Record<ReportReason, string> = {
  ...LAYER_LIMITS,
  unsupported_language: "нет измерителя", tool_missing: "программа недоступна",
  tool_version: "Файл не разобран: в нём ошибка или нужна более новая версия инструмента", timeout: "истёк срок", parse_error: "ошибка разбора",
  import_targets_limit: "Слишком много данных о целях импортов. Укажите точное написание путей или разбейте правку на карточки",
  no_copy: "нет подходящей копии", deps_missing: "нет зависимостей", too_large: "большой файл", too_many: "предел числа файлов",
  binary: "двоичный файл", symlink: "символическая ссылка", generated: "порождённый файл", vendored: "сторонний код", excluded: "исключён из проверки", policy_unknown_field: "Неизвестное поле в политике Империума", policy_invalid: "некорректная политика",
  policy_unavailable: "не удалось прочитать политику Империума",
  tool_error: "сбой измерителя", catalog_missing: "нет каталога исходной локали",
  catalog_format: "поддерживаются только каталоги JSON", catalog_limit: "Слишком много ключей или замечаний по переводам", catalog_invalid: "некорректный каталог JSON",
};
const MAX_LINES = 20;
const languageOf = (language: QualityReport["unmeasured"][number]["language"]): string => language === "other" ? "другие языки" : language;

/** Пределы качества, которые автор узнаёт до сдачи, а не из возврата. Режим наблюдения карточку не держит — и не говорит. */
export function qualityRule(stage: WorkStage): string | undefined {
  const step = stage.verify.find((one) => one.kind === "quality");
  if (step?.kind !== "quality" || step.mode === "observe") return undefined;
  const { complexity, functionLines, fileLines } = step.limits;
  const others = Object.entries(step.byLanguage).flatMap(([language, own]) => (own.complexity === undefined ? [] : [`${language} — ${own.complexity}`]));
  const limits = [
    ...(complexity === null ? [] : [`сложность функции не выше ${complexity}${others.length === 0 ? "" : ` (${others.join(", ")})`}`]),
    ...(complexity !== null || others.length === 0 ? [] : [`сложность функции не выше: ${others.join(", ")}`]),
    ...(functionLines === null ? [] : [`функция не длиннее ${functionLines} строк`]),
    ...(fileLines === null ? [] : [`новый файл не длиннее ${fileLines} строк`]),
  ];
  return `После сдачи Империум измерит качество нового кода: ${[...limits, "код на Go отформатирован `gofmt` и без замечаний `go vet`"].join("; ")}. ` +
    "Числа из `.bb/quality-guard.json` проекта главнее. Проверь до сдачи.";
}

const flat = (text: string): string => text.replace(/[\p{C}\s]+/gu, " ").slice(0, 320);

/** Путь для оболочки: имя с пробелом или кавычкой не распадётся на части. */
const quotedPath = (path: string): string => (/^[\w./-]+$/.test(path) ? path : `'${flat(path).replaceAll("'", "'\\''")}'`);

function describe(item: QualityFinding): string {
  if (item.performance) return performanceFindingText(item.performance);
  if (item.layer) return flat(layerFindingText(item.path, item.line, item.layer));
  if (item.translation) return translationFindingText(item.path, item.symbol, item.translation.locale, item.translation.rule);
  const name = `${flat(item.path)}:${item.line}`;
  if (item.metric === "policy_changed") return `${name} — ${LABELS[item.metric]}`;
  if (item.metric === "gofmt") return `${name} — файл не отформатирован, выполни \`gofmt -w -- ${quotedPath(item.path)}\``;
  const symbol = item.symbol === null ? "" : `${flat(item.symbol)}: `;
  const prior = item.base === null ? "" : ` (было ${item.base})`;
  return `${name} — ${symbol}${LABELS[item.metric]} ${item.value}, предел ${item.limit}${prior}`;
}

export function qualityFailureText(reader: SqlReader, key: QualityCheckKey): string {
  const report = readQuality(reader, key.task_id, key.round, key.step);
  if (!report) return "";
  const findings = blockedFindings(reader, key);
  const blocked = new Set(report.blocked);
  const remarks = report.findings.filter((item) => item.kind === "remark" && !blocked.has(item.id));
  const rows = [
    ...(report.syntaxErrors ?? []).map((path) => ({ profile: "static", text: flat(path) + " — ошибка разбора" })),
    ...[...findings, ...remarks].map((item) => ({ profile: qualityProfileOf(item.metric), text: describe(item) })),
    ...report.unmeasured.filter((row) => qualityProfileOf(row.metric) !== "static" && blocksMeasurement(report, row))
      .map((row) => ({ profile: qualityProfileOf(row.metric), text: gapLine(row) })),
  ];
  const total = rows.length + (report.blockedTotal ?? findings.length) - findings.length;
  const summary = (report.blockedTotal !== undefined || rows.some(({ profile }) => profile !== "static")) && total > MAX_LINES;
  const limit = summary ? MAX_LINES - 1 : MAX_LINES;
  const lines = sampleQualityProfiles(rows, limit, ({ profile }) => profile).map(({ text }) => text);
  if (summary) lines.push(`Ещё замечаний: ${total - lines.length}`);
  return lines.join("\n");
}

const noteworthy = (report: QualityReport): QualityFinding[] => report.findings.filter((item) => item.kind === "remark" || item.kind === "waived" || item.metric === "layers");
const REVIEW_ORDER: Record<QualityFinding["kind"], number> = { waived: 0, new: 1, grown: 1, remark: 2, debt: 2 };

export function qualityReviewNote(reader: SqlReader, review: PipelineCard, subject: PipelineCard, stage: WorkStage): string | undefined {
  const quality = stage.verify.findIndex((step) => step.kind === "quality");
  const reviewer = stage.verify.findIndex((step, index) => index > quality && step.kind === "agent");
  if (quality < 0 || reviewer !== review.step) return undefined;
  const report = readQuality(reader, subject.task_id, review.round, quality);
  if (report === undefined) return undefined;
  // Прежний долг файла автор не трогал: ревьюеру он не поручается.
  const notes = report.findings.filter((item) => item.kind !== "debt").sort((a, b) => REVIEW_ORDER[a.kind] - REVIEW_ORDER[b.kind]);
  const gaps = report.status === "unmeasured" ? gapLines(report).slice(0, MAX_LINES) : [];
  if (notes.length === 0) return gaps.length === 0 ? undefined : gaps.join("\n");
  const rows = [
    ...notes.map((item) => ({ profile: qualityProfileOf(item.metric), text: `- ${describe(item)}${item.kind === "waived" ? " — автор дважды не устранил. Ложная тревога — прими, иначе верни с замечанием." : ""}` })),
    ...gaps.map((text) => ({ profile: "gaps", text })),
  ];
  const limit = rows.length > MAX_LINES ? MAX_LINES - 1 : MAX_LINES;
  const lines = sampleQualityProfiles(rows, limit, ({ profile }) => profile).map(({ text }) => text);
  if (rows.length > limit) lines.push(`- Не уместилось замечаний: ${rows.length - limit}`);
  return ["Замечания качества", ...lines].join("\n");
}

function gapLine(row: QualityReport["unmeasured"][number]): string {
  return `- Не измерено: ${languageOf(row.language)}, ${LABELS[row.metric]}, ${row.files} файл(ов) — ${WHY[row.reason]}${row.location ? ` (${flat(row.location)})` : ""}`;
}

function gapLines(report: QualityReport): string[] {
  const reasons = [...new Set(report.unmeasured.map(({ reason, metric, location }) => location ? `${LABELS[metric]}: ${WHY[reason]}` : WHY[reason]))].join(" · ");
  if (report.unmeasuredExamples) {
    const paths = report.unmeasuredExamples.map(flat).join(", ");
    return [`- Не измерено · ${report.unmeasuredFiles}: ${paths} · ${reasons}`];
  }
  if (report.unmeasuredFiles === 0 && reasons) return [`- Ограничения замера · ${reasons}`];
  const lines = report.unmeasured.map(gapLine);
  if (report.mode === "observe") {
    lines.unshift(...(report.syntaxErrors ?? []).slice(0, MAX_LINES).map((path) => "- Замечание: " + flat(path) + " — ошибка разбора"));
  }
  if (report.status !== "unmeasured") return lines;
  return [unmeasuredLabel(report.unmeasuredFiles), ...(lines.length === 0 ? ["- Сбой измерителя"] : lines)];
}

function qualityLines(report: QualityReport): string[] {
  return [
    ...(report.performance ?? []).map(item => "- " + performanceSummaryText(item)),
    ...report.measured.map((row) => `- Измерено: ${languageOf(row.language)}, ${LABELS[row.metric]}, ${row.files} файл(ов), ${row.tool}`),
    ...gapLines(report),
    ...noteworthy(report).filter((item) => item.metric !== "policy_changed").map((item) =>
      `- ${item.kind === "waived" ? "Принято с замечанием" : item.kind === "debt" ? "Было и раньше" : "Замечание"}: ${describe(item)}`),
  ];
}

export function qualitySection(reader: SqlReader, version: PipelineVersion, done: readonly PipelineCard[]): string[] {
  if (!version.stages.some((stage) => stage.kind !== "owner" && stage.verify.some((step) => step.kind === "quality"))) return [];
  const reports = done.flatMap((card) => {
    const report = readQuality(reader, card.task_id, card.round);
    return report === undefined ? [] : [{ no: card.no, report }];
  });
  const changes = reports.some(({ report }) => report.findings.some((item) => item.metric === "policy_changed"));
  const lines = reports.flatMap(({ no, report }) => {
    const items = qualityLines(report);
    return items.length === 0 ? [] : [`### Карточка №${no}`, "", ...items, ""];
  });
  const debt = reports.reduce((sum, { report }) => sum + report.findings.filter((item) => item.kind === "debt").length, 0);
  return ["## Качество", "", ...(changes ? ["- Изменена политика качества репозитория", ""] : []),
    ...(lines.length === 0 ? ["Код не менялся либо язык не поддержан.", ""] : lines), `Долг: ${debt}`, ""];
}

export function wholeQualitySection(report: QualityReport | undefined): string[] {
  if (report === undefined) return [];
  const lines = [
    ...(report.performance ?? []).map(item => "- " + performanceSummaryText(item)),
    ...gapLines(report),
    ...report.findings.map(item => `- ${item.kind === "debt" ? "Долг: " : ""}${describe(item)}`),
  ];
  return lines.length === 0 ? [] : ["## Качество кода: общая проверка", "", ...lines, ""];
}
