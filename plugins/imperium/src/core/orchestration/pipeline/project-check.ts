import { chooseCheck, PassportCommand, type ProjectPassport } from "../../domain/project-passport.ts";
import type { CheckDigestRenderer } from "../../domain/check-digest.ts";
import { cleanCheckDigest, cleanCheckOutput, cleanCheckTail } from "../../storage/check-output.ts";
import { readJson } from "../../storage/json-read.ts";
import { failedCommand, failedWholeCommand, type CommandResult, type ProjectCheckEvidence, type ProjectCommandEvidence, type WholeCheckReport, wholeCheckKey, wholeCheckOf } from "../../storage/pipeline-whole-check.ts";
import { readPassport, savePassport } from "../../storage/project-passport.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { projectSetting } from "./project-check-settings.ts";
import { safeWholeReport } from "./whole-check.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";

export type PassportCheck = NonNullable<ProjectPassport["check"]>;

export interface ProjectCheckSelection {
  readonly setting?: string;
  readonly check?: PassportCheck;
  readonly unavailable?: string;
}

export const FILES_UNREADABLE = "не удалось прочитать файлы проекта";
export const TARGET_ADDED = "до заявки такой команды не было";
const TOO_LONG = "команда проекта длиннее предела карточки исправления";

function selectCheck(passport: ProjectPassport, check = passport.check, missing?: string): ProjectCheckSelection {
  const setting = projectSetting(passport);
  if (passport.checkOff) return { setting };
  if (!check) return { setting, ...(missing ? { unavailable: missing } : {}) };
  return PassportCommand.safeParse(check.command).success ? { setting, check } : { setting, unavailable: TOO_LONG };
}

export async function effectiveProjectCheck(uow: UnitOfWork, project: string, now: number,
  readFiles: (() => Promise<ReadonlyMap<string, string> | undefined>) | undefined,
  previous: () => PassportCheck | undefined): Promise<ProjectCheckSelection> {
  const passport = uow.read(reader => readPassport(reader, project));
  if (passport.checkOff || passport.check?.by === "owner") return selectCheck(passport);
  if (!readFiles) return selectCheck(passport, null);
  const files = await readFiles().catch(() => undefined);
  const pinned = files === undefined ? previous() ?? null : null;
  const found = files && chooseCheck(files);
  const observed: PassportCheck | null | undefined = found && { ...found, by: "code" };
  const changed = uow.run(tx => {
    const current = readPassport(tx, project);
    if (current.checkOff || current.check?.by === "owner") return selectCheck(current);
    if (observed === undefined) return selectCheck(current, pinned, FILES_UNREADABLE);
    if (JSON.stringify(observed) !== JSON.stringify(current.check) && tx.get("SELECT 1 FROM project WHERE id=?", [project])) {
      savePassport(tx, project, { check: observed }, "pipeline", now);
    }
    return selectCheck(current, observed);
  });
  return changed.ok ? changed.value : selectCheck(passport, observed === undefined ? pinned : observed, observed === undefined ? FILES_UNREADABLE : undefined);
}

const baseKey = (id: string) => `${wholeCheckKey(id)}:passport-base`;
const progressKey = (id: string) => `${wholeCheckKey(id)}:passport-pending`;

export function pinProjectCheckBase(tx: Parameters<typeof metaSet>[0], id: string, head: string, now: number): void {
  if (metaGet(tx, baseKey(id)) === undefined) metaSet(tx, baseKey(id), head, now, "pipeline");
}
export const projectCheckBase = (reader: SqlReader, id: string): string | undefined => metaGet(reader, baseKey(id));

export interface ProjectProgress {
  readonly selection: ProjectCheckSelection;
  readonly candidate?: ProjectCommandEvidence;
  readonly baseline?: ProjectCommandEvidence;
}

export interface CheckProgress {
  readonly proof: WholeCheckReport;
  readonly tail: string;
  readonly projectOutput?: { readonly command: string; readonly tail: string };
  readonly projectOutputs?: readonly { readonly command: string; readonly tail: string }[];
  readonly project?: ProjectProgress;
  readonly rules?: Readonly<Record<string, ProjectProgress>>;
}

function pendingCheck(reader: SqlReader, id: string, head: string) {
  const saved = readJson(metaGet(reader, progressKey(id))) as { plan: string; progress: CheckProgress } | undefined;
  return saved?.progress.proof.candidateHead === head ? saved : undefined;
}

export function projectCheckProgress(reader: SqlReader, id: string, head: string, plan: string): CheckProgress | undefined {
  const saved = pendingCheck(reader, id, head);
  return saved?.plan === plan ? saved.progress : undefined;
}

export function knownProjectCheck(reader: SqlReader, id: string, head: string): PassportCheck | undefined {
  const pending = pendingCheck(reader, id, head)?.progress.project?.selection.check;
  if (pending?.by === "code") return pending;
  const report = wholeCheckOf(reader, id);
  const check = report?.candidateHead === head ? report.projectCheck : undefined;
  if (check?.command && check.source !== "Владелец") return { command: check.command, source: check.source, by: "code" };
}

export function saveProjectCheckProgress(tx: Parameters<typeof metaSet>[0], plan: string, progress: CheckProgress, now: number): void {
  metaSet(tx, progressKey(progress.proof.runId), JSON.stringify({ plan, progress: { ...progress,
    tail: cleanCheckTail(tx, progress.tail),
    ...(progress.projectOutput ? { projectOutput: { ...progress.projectOutput, tail: cleanCheckOutput(tx, progress.projectOutput.tail) } } : {}),
    ...(progress.projectOutputs ? { projectOutputs: progress.projectOutputs.map(item => ({ ...item, tail: cleanCheckOutput(tx, item.tail) })) } : {}),
    proof: safeWholeReport(tx, progress.proof) } }), now, "pipeline");
}

export const forgetProjectCheckProgress = (tx: Parameters<typeof metaDelete>[0], id: string): void => metaDelete(tx, progressKey(id));

const NETWORK = /\b(?:EAI_AGAIN|ENETUNREACH|ENETDOWN|ERR_PNPM_FETCH_[A-Z_]+)\b|could not resolve host|temporary failure in name resolution|network is unreachable|no such host/i;
const MAKE_MISSING = /^make(?:\[\d+\])?: \*\*\* .* Error 127\s*$/m;
const NO_TARGET = /no rule to make target [^\r\n]+\.\s+stop\.?$|missing script:|^error command "[^"]+" not found|ERR_PNPM_NO_SCRIPT|script not found:|justfile does not contain recipe|task: task ["'][^"']+["'] does not exist/im;
const PREREQUISITE = /no rule to make target [^\r\n]+, needed by/i;

export function projectCommandEvidence(head: string, command: string, outcome: CommandResult | undefined, tail: string,
  render: CheckDigestRenderer | undefined, owner: object): ProjectCommandEvidence {
  const exitCode = outcome?.exitCode ?? null;
  const unavailable = outcome?.timedOut ? "истёк срок"
    : outcome?.missing ? "нет программы"
    : exitCode === null ? "команда не запустилась или копия недоступна" : undefined;
  const signals: NonNullable<ProjectCommandEvidence["signals"]>[number][] = [];
  if (exitCode !== 0 && NETWORK.test(tail)) signals.push("network");
  if (exitCode === 127 || (exitCode !== 0 && MAKE_MISSING.test(tail))) signals.push("program");
  const targetMissing = exitCode !== 0 && NO_TARGET.test(tail) && !PREREQUISITE.test(tail);
  const digest = cleanCheckDigest(owner, outcome?.digest);
  const safeTail = cleanCheckOutput(owner, tail);
  const summary = outcome && digest && render
    ? render(cleanCheckOutput(owner, command), { exitCode, timedOut: outcome.timedOut, durationMs: outcome.durationMs ?? 0 }, digest, safeTail)
    : [unavailable ?? `код ${exitCode}`, safeTail.slice(-3900)].filter(Boolean).join("\n");
  const paths = outcome?.changedPaths?.slice(0, 40).map(path => cleanCheckOutput(owner, path).slice(0, 256));
  return { head, exitCode, summary: summary.slice(0, 4000), ...(unavailable ? { unavailable } : {}),
    ...(signals.length ? { signals } : {}), ...(targetMissing ? { targetMissing } : {}), ...(paths?.length ? { changedPaths: paths } : {}) };
}

export function unavailableProjectCheck(head: string, reason: string): ProjectCheckEvidence {
  return { command: "", source: "", outcome: "unavailable", reason, candidate: { head, exitCode: null, summary: reason } };
}

export function sharedProjectCheck(owner: object, check: PassportCheck, { proof, tail, projectOutput, projectOutputs }: CheckProgress,
  render: CheckDigestRenderer | undefined): ProjectCheckEvidence | undefined {
  const shared = proof.checks.find(one => one.command === check.command);
  if (!shared) return undefined;
  const ownTail = projectOutputs?.find(one => one.command === check.command)?.tail
    ?? (projectOutput?.command === check.command ? projectOutput.tail : undefined);
  const selected = proof.checks.find(failedWholeCommand);
  const candidate = projectCommandEvidence(proof.candidateHead, check.command, shared,
    ownTail ?? (selected === shared ? tail : ""), render, owner);
  const outcome = shared.previousFailures?.length ? "preexisting" : failedCommand(shared) ? "fail" : "pass";
  return { command: check.command, source: check.source, candidate, sourceRefs: shared.sourceRefs, outcome };
}

function comparedProjectCheck(candidate: ProjectCommandEvidence, baseline?: ProjectCommandEvidence): Pick<ProjectCheckEvidence, "outcome" | "reason"> {
  if (candidate.unavailable) return { outcome: "unavailable", reason: candidate.unavailable };
  if (candidate.exitCode === 0) return { outcome: "pass" };
  if (!baseline) return { outcome: "unavailable", reason: "исходная вершина недоступна" };
  if (baseline.targetMissing) return { outcome: "fail", reason: TARGET_ADDED };
  if (baseline.unavailable) return { outcome: "unavailable", reason: baseline.unavailable };
  if (baseline.exitCode === 0) return { outcome: "fail" };
  const shared = candidate.signals?.find(signal => baseline.signals?.includes(signal));
  if (shared) return { outcome: "unavailable", reason: shared === "network" ? "недоступна сеть" : "нет программы" };
  return { outcome: "preexisting" };
}

export function projectCheckReport(check: PassportCheck, candidate: ProjectCommandEvidence,
  baseline?: ProjectCommandEvidence): ProjectCheckEvidence {
  return { command: check.command, source: check.source, candidate, ...comparedProjectCheck(candidate, baseline),
    ...(baseline ? { baseline } : {}) };
}
