// Получение идентичности узла при старте (P31-05b): `ensureNodeIdentity` в фоне, старт её не ждёт. Вся логика запуска здесь:
// в композиции ветвления запрещены (ADR-0007 п. 9). Исключение — член кластера: пропажа ключа включает ему безопасный режим,
// и старт обязан знать это до разбора остановок. Работа принадлежит своему запуску: остановка и новый запуск закрывают ей
// запись, остановка дожидается начатой записи файла, поздний ответ не публикуется. Пути и тексты ошибок никуда не идут —
// только коды. Приватный ключ остаётся между хранилищем и криптографией.
import { randomUUID } from "node:crypto";
import { admitOwnNode, type NodeLocalDeps } from "../../core/application/ops/node-local.ts";
import { readLocalNode, type LocalNodeView } from "../../core/application/view/node-read.ts";
import { fingerprintOf } from "../../core/federation/fingerprint.ts";
import { ensureNodeIdentity, isMember } from "../../core/federation/identity.ts";
import type { NodeKeyStorePort } from "../../core/federation/key-store-port.ts";
import type { ClockPort } from "../../core/ports/clock.ts";
import type { NodeIdentityState } from "../../core/ports/node-identity.ts";
import { readMeta } from "../../core/storage/meta.ts";
import type { SafeModeState } from "../../core/storage/safe-mode.ts";
import { StorageBusyError } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createArtifactDir, type ArtifactDirSdk } from "./artifact-dir.ts";
import { createNodeKeyStore } from "./credential-store.ts";
import { safeLog } from "./events.ts";
import { createNodeCrypto } from "./federation-key-store.ts";

/** Что участок берёт из контекста фазы `transports` корня. */
export interface NodeIdentityContext {
  readonly bb: {
    readonly storage: ArtifactDirSdk;
    readonly log: { warn(message: string): void };
    onDispose(hook: () => void | Promise<void>): void;
  };
  readonly storage: { readonly uow: UnitOfWork; readonly safeMode: SafeModeState };
  readonly clock: ClockPort;
  /** Подаёт корень: созданный ключ сразу известен очистителю (P7-08b). */
  readonly trackKeys?: (keys: NodeKeyStorePort) => NodeKeyStorePort;
}

export interface NodeIdentityOptions {
  readonly createKeys?: (ctx: NodeIdentityContext) => NodeKeyStorePort;
}

interface Run {
  ctx?: NodeIdentityContext;
  stopped: boolean;
  state: NodeIdentityState;
  /** Начатая запись файла ключа: остановка дожидается её. */
  write: Promise<unknown>;
  /** Отложенный повтор самодопуска: остановка его снимает. */
  retry?: ReturnType<typeof setTimeout>;
}

/** Паузы перед повтором самодопуска (занятая база освобождается сама); дальше — с последней паузой до успеха либо выгрузки. */
const ADMIT_RETRY_MS = [250, 1_000, 5_000, 30_000] as const;

/** Свой узел одиночной установки допускается сам (D1181); не записалось — повторяется (D1195), в журнале одна строка. */
function admit(run: Run, ctx: NodeIdentityContext, deps: NodeLocalDeps, attempt: number): void {
  if (run.stopped) return;
  let failure: string | undefined;
  try {
    const admitted = ctx.storage.uow.run((tx) => admitOwnNode(tx, deps, ctx.clock.now(), randomUUID));
    if (!admitted.ok) failure = admitted.error.code;
  } catch (error) {
    failure = error instanceof StorageBusyError ? "storage_busy" : "storage_failed";
  }
  if (failure === undefined) return;
  if (attempt === 0) safeLog((line) => ctx.bb.log.warn(line))(`Свой узел не допущен (${failure})`);
  // Безопасный режим сам не снимается: повторять нечего.
  if (failure === "safe_mode") return;
  run.retry = setTimeout(() => admit(run, ctx, deps, attempt + 1), ADMIT_RETRY_MS[Math.min(attempt, ADMIT_RETRY_MS.length - 1)]);
}

const fileKeys = ({ bb, storage }: NodeIdentityContext): NodeKeyStorePort => createNodeKeyStore({
  dir: createArtifactDir(bb.storage),
  keyState: () => {
    const meta = storage.uow.read((reader) => readMeta(reader));
    return meta.ok && meta.value?.keyState === "ok" ? "ok" : "key_missing";
  },
});

/** Член кластера, как в `ensureNodeIdentity`: только ему пропажа ключа включает безопасный режим. */
const waitsForIdentity = (uow: UnitOfWork): boolean => {
  const meta = uow.read((reader) => readMeta(reader));
  return meta.ok && meta.value !== null && isMember(uow, meta.value);
};

function open(run: Run): void {
  if (run.stopped) throw new Error("stopped");
}

async function identify(run: Run, ctx: NodeIdentityContext, createKeys: (ctx: NodeIdentityContext) => NodeKeyStorePort): Promise<NodeIdentityState> {
  const { uow, safeMode } = ctx.storage;
  const store = createKeys(ctx);
  const keys = ctx.trackKeys?.(store) ?? store;
  const result = await ensureNodeIdentity({
    uow: {
      read: (fn) => uow.read(fn),
      run: (fn, options) => {
        open(run);
        return uow.run(fn, options);
      },
    },
    keys: {
      readNodeKey: () => keys.readNodeKey(),
      writeNodeKey: async (material) => {
        open(run);
        const written = keys.writeNodeKey(material);
        run.write = written.catch(() => undefined);
        return written;
      },
    },
    state: safeMode, crypto: createNodeCrypto(), newId: randomUUID, now: ctx.clock.now, createdBy: "orchestration",
  });
  if (!result.ok) return { status: "failed", code: result.error.code };
  return result.value.status === "ready" ? { status: "ready", ...result.value.identity } : { status: "key_missing" };
}

async function launch(
  run: Run, ctx: NodeIdentityContext, createKeys: (ctx: NodeIdentityContext) => NodeKeyStorePort, print: NodeLocalDeps["fingerprintOf"],
): Promise<void> {
  const state = await identify(run, ctx, createKeys).catch((): NodeIdentityState => ({ status: "failed", code: "identity_failed" }));
  if (run.stopped) return;
  run.state = state;
  if (state.status !== "ready") return safeLog((line) => ctx.bb.log.warn(line))(`Идентичность узла не получена (${state.status === "failed" ? state.code : state.status})`);
  admit(run, ctx, { identity: () => state, fingerprintOf: print }, 0);
}

const NOTHING: LocalNodeView = { nodeId: null, instanceUuid: null, identity: "pending", fingerprint: null, admission: null, admitted: false };

export function createNodeIdentityStart(options: NodeIdentityOptions = {}) {
  const createKeys = options.createKeys ?? fileKeys;
  const crypto = createNodeCrypto();
  const print = (publicKey: string): string | null => fingerprintOf(crypto, publicKey);
  let current: Run | undefined;
  let startStatus: (() => { readonly reason: string | null }) | undefined;

  /** Новый запуск: прежнему запись закрыта. Возвращает чтение состояния именно этого запуска. */
  const begin = (): (() => NodeIdentityState) => {
    if (current !== undefined) current.stopped = true;
    const run: Run = { stopped: false, state: { status: "pending" }, write: Promise.resolve() };
    current = run;
    return () => run.state;
  };

  return {
    begin,
    /** Читатель состояния корня, до хранилища: новый старт. */
    observe: ({ status }: { readonly status: () => { readonly reason: string | null } }): void => {
      if (current !== undefined) current.stopped = true;
      current = undefined;
      startStatus = status;
    },
    /** Запускает получение идентичности; у члена кластера дожидается её либо выгрузки, иначе возвращается сразу. */
    transports: (ctx: NodeIdentityContext): Promise<void> | undefined => {
      if (current === undefined) begin();
      const run = current!;
      run.ctx = ctx;
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      ctx.bb.onDispose(async () => {
        run.stopped = true;
        clearTimeout(run.retry);
        release();
        await run.write;
      });
      // Бросить здесь может только журнал хоста: ронять из-за него процесс нельзя.
      const done = launch(run, ctx, createKeys, print).catch(() => undefined);
      return waitsForIdentity(ctx.storage.uow) ? Promise.race([done, released]) : undefined;
    },
    fingerprintOf: print,
    /** Идентичность текущего запуска; запуска нет — ещё не получена. */
    state: (): NodeIdentityState => current?.state ?? { status: "pending" },
    diagnostics: (): LocalNodeView => {
      const run = current;
      if (run?.ctx !== undefined) return run.ctx.storage.uow.read((reader) => readLocalNode(reader, run.state, print));
      // На следующих стартах после потери ключа участки не запускаются (карантин): причину называет сам старт.
      return startStatus?.().reason === "key_missing" ? { ...NOTHING, identity: "key_missing" } : NOTHING;
    },
  };
}
