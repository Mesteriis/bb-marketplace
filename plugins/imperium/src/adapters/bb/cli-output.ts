import { storageSizeLines, type StorageSizes } from "../../core/domain/storage-sizes.ts";
import type { PluginCliResult } from "@get-bb/plugin-sdk";
import type { PipelineForecastsView } from "../../core/application/forecast/pipeline-view.ts";
import type { AttentionRead } from "../../core/application/view/attention-read.ts";
import type { readRunView, RunRow } from "../../core/application/view/pipeline-read.ts";
import type { DispatcherHealth } from "../../core/ports/dispatcher-health.ts";
import type { CliOperation } from "./cli-operations.ts";
import { IDEA_REFUSALS } from "./idea-tool.ts";
import { outward } from "./panel.ts";

export const finishStartedCli = {
  option: "Доделать начатое и встать на паузу",
  needsRunning: "Доделать начатое можно только у идущей заявки.",
  active: "Доделываем начатое",
  enabled: "Заявка доделывает начатые карточки.",
  held: "Не начинается: доделываем начатое",
  done: "Начатое закончено, новые карточки не запускались",
  blocked: (cards: string) => `Начатое ждёт незапущенных карточек${cards ? " · " + cards : ""}`,
} as const;

const ERRORS: Readonly<Record<string, string>> = {
  not_found: "Объект не найден или недоступен.",
  invalid_payload: "Некорректные данные команды. См. --help.",
  project_required: "Укажите проект Империума через --project.",
  run_state_conflict: "В текущем состоянии заявку нельзя поставить на паузу.",
  rev_conflict: "Заявка изменилась. Откройте её снова.",
  merge_pending: "Империум ещё проверяет исход слияния. Повторите позже.",
  restore_failed: "Список резервных копий недоступен.",
  forecast_unavailable: "Прогноз пока недоступен.",
  storage_unavailable: "Не удалось прочитать данные Империума.",
  outcome_unknown: "Исход команды неизвестен. Проверьте состояние заявки.",
  cancelled: "Вызов отменён.",
  owner_required: "Менять этот режим может только владелец.",
};

const INVALID = new Set(["invalid_input", "invalid_payload", "invalid_envelope", "project_required", "project_ambiguous", "title_invalid", "text_invalid"]);
const HIDDEN = new Set(["not_found", "campaign_not_found", "not_allowed", "permission_denied", "scope_mismatch", "transport_not_allowed",
  "thread_unverified", "thread_project_unlinked", "node_read_unavailable", "project_unlinked", "project_foreign", "project_unknown", "executor", "unverified", "untraced"]);
const STATE = new Set(["run_state_conflict", "rev_conflict", "merge_pending", "limit", "no_pipeline"]);

function exitOf(code: string, status?: string): number {
  if (INVALID.has(code)) return 2;
  if (HIDDEN.has(code) || code === "window_required" || code === "owner_required") return 3;
  if (STATE.has(code) || status === "conflict") return 4;
  return 5;
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = { "\\b": "\\u0008", "\\t": "\\u0009", "\\n": "\\u000a", "\\f": "\\u000c", "\\r": "\\u000d" };

function cliJson(payload: unknown): string {
  // Сопоставляем готовые escape-последовательности целиком, чтобы буквальная строка «\\n» не стала переводом строки.
  return JSON.stringify(payload).replace(/\\(?:["\\/bfnrt]|u[0-9a-f]{4})|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, token => token.startsWith("\\")
    ? SHORT_ESCAPES[token] ?? token
    : token.split("").map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
}

const NOW = {
  planned: "Планируется", working: "В работе", waiting_slot: "Ждёт места", rework: "Доработка", checking: "Идёт проверка",
  waiting_owner: "Ждёт владельца", paused: "На паузе", stopped: "Остановлена", done: "Принята",
} as const;
const CARDS: Readonly<Record<string, string>> = {
  new: "Новая", work: "В работе", quality: "Оценка качества", commands: "Проверки", review: "Ревью", test: "Тестирование",
  rework: "Доработка", merging: "Слияние", accepted: "Принята", waiting_owner: "Ждёт владельца", cancelled: "Отменена",
};
const WAIT: Readonly<Record<string, string>> = {
  result_ready: "приёмки результата", stage_ready: "решения по стадии", permission_pending: "разрешения", run_stalled: "решения после простоя",
  limit_hours: "решения о сроке", limit_cards: "решения о числе карточек", cards_waiting: "ответов по карточкам", change_damaged: "разбора изменения",
};
const clean = (text: string) => text.replace(/\p{Cc}/gu, " ").slice(0, 250);

function lines<T>(rows: readonly T[], empty: string, render: (row: T) => string): string {
  if (rows.length === 0) return empty;
  const shown = rows.slice(0, 20).map(render);
  if (shown.length < rows.length) shown.push(`Ещё ${rows.length - shown.length}. Полный список — с --json.`);
  return shown.join("\n");
}

function forecastText(value?: PipelineForecastsView): string {
  const ready = value?.forecasts[0]?.ready;
  if (ready?.p50.status !== "value") return "Прогноз пока недоступен.";
  const minutes = (ms: number) => `${Math.ceil(ms / 60_000)} мин`;
  const reserve = ready.p90.status === "value" ? `, с запасом ${minutes(ready.p90.remainingMs)}` : "";
  return `Прогноз до готовности результата — ${minutes(ready.p50.remainingMs)}${reserve}.`;
}

const renderRun = ({ run, cards }: NonNullable<ReturnType<typeof readRunView>>) => [
  `${clean(run.title)} (${run.runId})`,
  `Стадия — ${clean(run.stageTitle ?? "пока нет")}. ${NOW[run.now.kind]}. Карточек принято ${run.accepted} из ${run.total}.`,
  ...(run.finishStarted ? [finishStartedCli.active] : []),
  ...(run.finishStartedDone ? [finishStartedCli.done] : []),
  ...(run.finishStartedBlocked === undefined ? [] : [finishStartedCli.blocked(clean(run.finishStartedBlocked))]),
  ...(run.waiting && !run.finishStartedDone && run.finishStartedBlocked === undefined ? [`Ждёт ${WAIT[run.waiting.reason] ?? "решения владельца"}.`] : []),
  lines(cards, "Карточек пока нет.", card => `${card.no === null ? "" : `№${card.no} `}${clean(card.title)} · ${card.heldForFinishStarted ? finishStartedCli.held : CARDS[card.state] ?? "В очереди"}`),
].join("\n");

const renderQuestions = ({ items }: AttentionRead) => lines(items, "Вопросов владельцу нет.", item => item.kind === "pipeline"
  ? `${clean(item.text)} (${item.pipeline.runId}) · ждёт ${WAIT[item.pipeline.reason] ?? "решения владельца"}` : clean(item.text || "Нужна сверка треда"));

function renderDiagnostics({ dispatcher, pairs, sizes, start }: {
  dispatcher?: DispatcherHealth | null; pairs?: { warnings?: string[] }; sizes?: StorageSizes;
  start?: { mainToolsetFallback?: string };
}): string {
  const status = dispatcher?.alert ? `Диспетчер требует внимания уже ${dispatcher.alert.minutes} мин. Подробности — в диагностике Империума.`
    : dispatcher ? "Диспетчер работает, предупреждений нет." : "Данные наблюдения за диспетчером пока недоступны.";
  const fallback = start?.mainToolsetFallback;
  return [status, ...(fallback ? [`Причина полного набора главного треда — ${clean(fallback)}.`] : []),
    ...(pairs?.warnings ?? []), ...(sizes ? storageSizeLines(sizes) : [])].join("\n");
}

interface Copy { readonly name: string; readonly at: number; readonly damaged: boolean; readonly compatible: boolean }
const renderCopies = ({ copies }: { copies: readonly Copy[] }) => lines(copies, "Резервных копий нет.", copy =>
  `${clean(copy.name)} · ${new Date(copy.at).toLocaleString("ru-RU")} · ${copy.damaged ? "повреждена" : copy.compatible ? "совместима" : "другая версия"}`);

interface Reply {
  readonly ok?: boolean;
  readonly status?: string;
  readonly code?: string;
  readonly value?: unknown;
  readonly runId?: string;
  readonly existing?: boolean;
  readonly reason?: keyof typeof IDEA_REFUSALS;
  readonly error?: { readonly code: string; readonly params?: { readonly state?: string } };
}

function render(name: CliOperation, body: Reply): string {
  switch (name) {
    case "runs": return lines((body.value as { runs: RunRow[] }).runs, "Заявок нет.", run => `${run.runId}  ${clean(run.title)} · ${NOW[run.now.kind]}${run.finishStarted ? " · " + finishStartedCli.active : run.finishStartedDone ? " · " + finishStartedCli.done : run.finishStartedBlocked !== undefined ? " · " + finishStartedCli.blocked(clean(run.finishStartedBlocked)) : ""}`);
    case "run": return renderRun(body.value as NonNullable<ReturnType<typeof readRunView>>);
    case "forecast": return forecastText(body.value as PipelineForecastsView);
    case "questions": return renderQuestions(body.value as AttentionRead);
    case "diagnostics": return renderDiagnostics(body.value as Parameters<typeof renderDiagnostics>[0]);
    case "backups": return renderCopies(body.value as { copies: readonly Copy[] });
    case "idea": return body.existing ? `Такая идея уже в бэклоге (${body.runId}).` : `Идея записана в бэклог (${body.runId}).`;
    case "pause": return "Заявка поставлена на паузу.";
  }
}

export function cliFailure(code: string, json: boolean, message?: string, status?: string): PluginCliResult {
  const exitCode = exitOf(code, status);
  const shown = HIDDEN.has(code) ? "not_found" : code;
  const stderr = (shown === "not_found" ? ERRORS.not_found : message ?? ERRORS[shown])
    ?? "Команда не выполнена. Подробности доступны в окне Империума.";
  return { exitCode, stderr, ...(json ? { stdout: cliJson({ ok: false, code: shown }) } : {}) };
}

export function cliReply(name: CliOperation, raw: unknown, json: boolean, forecast?: unknown, finishStarted = false): PluginCliResult {
  const body = outward(raw) as Reply;
  if (body.ok === true || body.status === "ok") {
    const extra = name === "run" ? `\n${forecastText((forecast as { value?: PipelineForecastsView } | undefined)?.value)}` : "";
    return { exitCode: 0, stdout: json ? cliJson(body) : `${name === "pause" && finishStarted ? finishStartedCli.enabled : render(name, body)}${extra}` };
  }
  const code = body.error?.code ?? body.code ?? body.reason ?? "not_allowed";
  const stateHint = finishStarted && code === "run_state_conflict" && body.error?.params?.state !== "running"
    ? finishStartedCli.needsRunning : undefined;
  const error = cliFailure(code, json, stateHint ?? (body.reason && IDEA_REFUSALS[body.reason]), body.status);
  return json && error.exitCode !== 3 ? { ...error, stdout: cliJson(body) } : error;
}
