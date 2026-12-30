// P7-14, выходы (7), (8), (12): чистое решение по наблюдению хоста. Таблица результатов по критерию — побеждает первая
// строка; неизвестное содержимое никогда не `pass` и не «файла нет». Кандидат запуска — отпечаток прочитанных байтов.
import { MAX_FILE_BYTES, type CheckObservation, type FileAnswer, type ObservedCriterion } from "../ports/file-check.ts";
import { sha256Hex } from "../storage/hash-chain.ts";

export { MAX_FILE_BYTES };

/** `command` — команда проекта (К4): пути у неё нет, значение — сама команда. */
export type ExpectKind = "exists" | "sha256" | "contains" | "command";
export interface Expectation {
  readonly kind: ExpectKind;
  /** У `exists` значения нет. */
  readonly value: string | null;
}

export type CheckReason =
  | "workspace_unavailable" | "file_missing" | "read_failed" | "path_outside" | "file_too_large" | "hash_mismatch" | "not_text"
  | "text_missing" | "record_incomplete" | "command_failed" | "command_timeout" | "command_not_run" | "command_missing"
  | "copy_missing" | "copy_changed";

export interface Verdict {
  readonly result: "pass" | "fail" | "blocked" | "inconclusive";
  readonly reason: CheckReason | null;
  /** Отпечаток и размер прочитанного файла; `null` — не прочитан. */
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
}

type Content = Extract<FileAnswer, { kind: "content" }>;
/** Что известно о файле: прочитан, отсутствует либо неизвестно почему. */
type Seen = { readonly file: Content } | { readonly absent: true } | { readonly unknown: Verdict };

const DIGEST = /^[0-9a-f]{64}$/;
const unknown = (result: "blocked" | "inconclusive", reason: CheckReason): { readonly unknown: Verdict } =>
  ({ unknown: { result, reason, sha256: null, sizeBytes: null } });

const trimmed = (path: string): string => path.replace(/\/+$/, "");

/** Рабочая копия годится, когда путь есть и host окружения — host попытки. */
const rootOf = ({ environment, attemptHostId }: CheckObservation): string | undefined =>
  environment !== null && environment.path !== "" && environment.hostId === attemptHostId ? trimmed(environment.path) : undefined;

function fileOf(answer: Content, requested: string): Seen {
  if (answer.path !== requested) return unknown("inconclusive", "path_outside");
  const sized = Number.isSafeInteger(answer.sizeBytes) && answer.sizeBytes >= 0;
  if (!sized || !DIGEST.test(answer.sha256)) return unknown("inconclusive", "read_failed");
  return answer.sizeBytes > MAX_FILE_BYTES ? unknown("inconclusive", "file_too_large") : { file: answer };
}

function seenOf(observation: CheckObservation, criterion: ObservedCriterion): Seen {
  const root = rootOf(observation);
  if (root === undefined) return unknown("blocked", "workspace_unavailable");
  const answer = criterion.read?.answer;
  if (answer === undefined || answer.kind === "failed") return unknown("inconclusive", "read_failed");
  if (answer.kind === "inconsistent") return unknown("blocked", "read_failed");
  return answer.kind === "missing" ? { absent: true } : fileOf(answer, `${root}/${criterion.path}`);
}

const known = (file: Content, result: "pass" | "fail", reason: CheckReason | null = null): Verdict =>
  ({ result, reason, sha256: file.sha256, sizeBytes: file.sizeBytes });

function contentVerdict(file: Content, { kind, value }: Expectation): Verdict {
  if (kind === "exists") return known(file, "pass");
  if (kind === "sha256") return file.sha256 === value ? known(file, "pass") : known(file, "fail", "hash_mismatch");
  if (file.contentEncoding !== "utf8") return unknown("inconclusive", "not_text").unknown;
  return value !== null && file.content.includes(value) ? known(file, "pass") : known(file, "fail", "text_missing");
}

const unread = (result: Verdict["result"], reason: CheckReason | null): Verdict => ({ result, reason, sha256: null, sizeBytes: null });

/** Решает код выхода. Без состояния копии итог не к чему привязать; чужая или незапущенная команда ничего не доказывает. */
function commandVerdict(observation: CheckObservation, { run }: ObservedCriterion, command: string | null): Verdict {
  if (rootOf(observation) === undefined || !observation.workspace) return unread("blocked", "workspace_unavailable");
  if (!run || run.command !== command) return unread("inconclusive", "command_not_run");
  if (run.timedOut) return unread("fail", "command_timeout");
  // Нет программы — настройка машины, а не работа автора: не `fail`, возврат на это не тратится.
  if (run.missing === true) return unread("inconclusive", "command_missing");
  if (run.exitCode === null) return unread("inconclusive", "command_not_run");
  return run.exitCode === 0 ? unread("pass", null) : unread("fail", "command_failed");
}

/** Итог по одному критерию. */
export function judge(observation: CheckObservation, criterion: ObservedCriterion, expect: Expectation): Verdict {
  // Нет копии с вершиной карточки: ни файлы, ни команды ничего не говорят о её работе.
  const refusal = observation.copy?.refusal;
  if (refusal) return unread("inconclusive", refusal);
  if (expect.kind === "command") return commandVerdict(observation, criterion, expect.value);
  const seen = seenOf(observation, criterion);
  if ("unknown" in seen) return seen.unknown;
  return "absent" in seen ? { result: "fail", reason: "file_missing", sha256: null, sizeBytes: null } : contentVerdict(seen.file, expect);
}

type Entry = [string, string];

/** Отпечаток каждого файлового критерия; `null` — содержимое хотя бы одного неизвестно. */
function fileEntries(observation: CheckObservation): Entry[] | null {
  const entries: Entry[] = [];
  for (const criterion of observation.criteria.filter((one) => one.run === undefined)) {
    const seen = seenOf(observation, criterion);
    if ("unknown" in seen) return null;
    entries.push([criterion.path, "absent" in seen ? "absent" : seen.file.sha256]);
  }
  return entries;
}

/**
 * sha256 массива `[путь, отпечаток либо "absent"]` по всем критериям, упорядоченного по пути; у критериев-команд — одна
 * запись с пустым путём и состоянием рабочей копии. `null` — критериев нет либо что-то из этого неизвестно. Свежее
 * наблюдение перед приёмкой считается той же функцией.
 */
export function candidateOf(observation: CheckObservation): string | null {
  const entries = fileEntries(observation);
  if (entries === null) return null;
  if (observation.criteria.some((criterion) => criterion.run !== undefined)) {
    if (!observation.workspace) return null;
    entries.push(["", observation.workspace]);
  }
  if (entries.length === 0) return null;
  return `files:${sha256Hex(JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))}`;
}
