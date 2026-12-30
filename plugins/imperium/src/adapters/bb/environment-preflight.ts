// Запуск preflight среды после старта (P3C-10): список host, по каждому — сбор с внешним пределом, `runPreflight` и запись.
// Вся логика запуска здесь: в композиции ветвления запрещены (ADR-0007 п. 9). Старт сбора не ждёт и от его сбоя не
// останавливается; после остановки плагина и после нового запуска записей нет. Host-проба отключена явно, пробного треда нет.
// Тексты и имена ошибок не пишутся ни в событие, ни в журнал хоста. Неудавшаяся запись не повторяется (повторный запуск —
// только следующим стартом): попытка окончена, код отказа виден в диагностике.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { runPreflight } from "../../core/application/assurance/environment/preflight.ts";
import type { HostProbePort } from "../../core/application/assurance/environment/probe-port.ts";
import {
  recordHostPreflight, recordHostsUnavailable, type CollectedReport, type CollectFailure, type HostListFailure, type PreflightWriter,
} from "../../core/application/assurance/environment/record.ts";
import { readEnvironment, type EnvironmentView } from "../../core/application/view/environment-read.ts";
import type { ClockPort } from "../../core/ports/clock.ts";
import { StorageBusyError, type StorageResult } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createEnvironmentProbe, PROBE_TIMEOUTS_MS, type EnvironmentProbe, type EnvironmentProbeDeps } from "./environment-probe.ts";
import { safeLog } from "./events.ts";

/** Внешний предел сбора по одному host, мс. */
export const COLLECT_LIMIT_MS = 30_000;

/** Контекст участка корня композиции (P3D-01c, фаза `transports`); до слияния корня тип локальный. */
export interface PreflightContext {
  readonly bb: Pick<BbPluginApi, "pluginId" | "server" | "hosts" | "sdk" | "onDispose" | "log">;
  readonly storage: { readonly uow: UnitOfWork };
  readonly nodeId: string;
  readonly bootId: string;
  readonly clock: ClockPort;
  /** Выгрузка плагина началась: свой хук мог ещё не выполниться. */
  readonly stopping?: () => boolean;
}

export interface PreflightOptions {
  readonly controllerPlatform?: string;
  readonly createProbe?: (deps: EnvironmentProbeDeps) => EnvironmentProbe;
}

interface Run {
  readonly ctx: PreflightContext;
  stopped: boolean;
  pending: boolean;
  /** Код последней неудавшейся записи запуска: в журнале событий его нет. */
  writeFailure?: string;
}

const TIMED_OUT = Symbol("timed_out");

async function within<T>(ms: number, run: () => Promise<T>): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Уникальные идентификаторы host либо код того, почему их нет. */
async function listHosts(bb: PreflightContext["bb"]): Promise<readonly string[] | HostListFailure> {
  try {
    const ids = await within(PROBE_TIMEOUTS_MS.read, async () => (await bb.sdk.hosts.list()).map((host) => host.id));
    if (ids === TIMED_OUT) return "hosts_list_timeout";
    return ids.length === 0 ? "hosts_list_empty" : [...new Set(ids)];
  } catch {
    return "hosts_list_failed";
  }
}

const notCollected = (): never => {
  throw new Error("environment preflight: nothing collected");
};
/** Порт после отказа сбора: поздний ответ и частично собранное в запись не попадают. */
const EMPTY_PORT: HostProbePort = {
  topology: notCollected, probeFiles: notCollected, probeCredentials: notCollected, probeEnforced: notCollected, platform: notCollected,
};

interface Collection {
  readonly port: HostProbePort;
  readonly collected: CollectedReport | CollectFailure;
}

/** Создание пробы и сбор: сбой любого из двух — `collect_failed`. */
async function collectFrom(create: () => EnvironmentProbe, hostId: string): Promise<Collection> {
  try {
    const probe = create();
    const report = await within(COLLECT_LIMIT_MS, () => probe.collect(hostId));
    return report === TIMED_OUT ? { port: EMPTY_PORT, collected: "collect_timeout" } : { port: probe, collected: report };
  } catch {
    return { port: EMPTY_PORT, collected: "collect_failed" };
  }
}

/** Код отказа записи либо `null`. Занятую базу и ошибку драйвера единица работы бросает, а не возвращает. */
function writeFailureOf(record: () => StorageResult<void>): string | null {
  try {
    const result = record();
    return result.ok ? null : result.error.code;
  } catch (error) {
    return error instanceof StorageBusyError ? "storage_busy" : "storage_error";
  }
}

const warn = (ctx: PreflightContext, what: string): void => safeLog((line) => ctx.bb.log.warn(line))(`Preflight среды: ${what}`);

export function createEnvironmentPreflight(options: PreflightOptions = {}) {
  const createProbe = options.createProbe ?? createEnvironmentProbe;
  let current: Run | undefined;

  const alive = (run: Run): boolean => !run.stopped && current === run && run.ctx.stopping?.() !== true;

  /** Зовётся только сразу после проверки `alive`: между ней и записью нет ожиданий. */
  const write = (run: Run, record: () => StorageResult<void>): void => {
    const failure = writeFailureOf(record);
    if (failure === null) return;
    run.writeFailure = failure;
    warn(run.ctx, `запись не выполнена (${failure})`);
  };

  const preflightHost = async (run: Run, writer: PreflightWriter, hostId: string, snapshot: readonly { readonly id: string }[]): Promise<void> => {
    const deps: EnvironmentProbeDeps = {
      bb: run.ctx.bb, hostProbe: "disabled", controllerPlatform: options.controllerPlatform, readHosts: () => snapshot,
    };
    const { port, collected } = await collectFrom(() => createProbe(deps), hostId);
    if (!alive(run)) return;
    if (typeof collected === "string") warn(run.ctx, `сбор не выполнен (${collected})`);
    const preflight = runPreflight(port, hostId);
    write(run, () => recordHostPreflight(writer, { preflight, collected, hostProbe: "disabled" }));
  };

  const launch = async (run: Run): Promise<void> => {
    const { ctx } = run;
    ctx.bb.onDispose(() => {
      run.stopped = true;
    });
    const writer: PreflightWriter = { uow: ctx.storage.uow, nodeId: ctx.nodeId, bootId: ctx.bootId, clock: ctx.clock, newId: randomUUID };
    const hosts = await listHosts(ctx.bb);
    if (!alive(run)) return;
    if (typeof hosts === "string") {
      warn(ctx, `сбор не выполнен (${hosts})`);
      write(run, () => recordHostsUnavailable(writer, { reason: hosts, hostProbe: "disabled" }));
    } else {
      // Один снимок списка на запуск: сборы не читают `hosts.list` заново.
      const snapshot = hosts.map((id) => ({ id }));
      await Promise.all(hosts.map((hostId) => preflightHost(run, writer, hostId, snapshot).catch(() => warn(ctx, "сбор не выполнен (preflight_failed)"))));
    }
    run.pending = false;
  };

  return {
    /** Запускает preflight и возвращается сразу. */
    transports: (ctx: PreflightContext): void => {
      const run: Run = { ctx, stopped: false, pending: true };
      current = run;
      void launch(run).catch(() => warn(ctx, "сбор не выполнен (preflight_failed)"));
    },
    /** Чтение карточки; `writeFailure` есть, только если запись этого запуска не удалась. */
    diagnostics: (): EnvironmentView & { readonly writeFailure?: string } => {
      if (current === undefined) return { pending: true, hosts: [], node: null };
      const view = readEnvironment(current.ctx.storage.uow, current.ctx.nodeId, current.ctx.bootId, current.pending);
      return current.writeFailure === undefined ? view : { ...view, writeFailure: current.writeFailure };
    },
  };
}
