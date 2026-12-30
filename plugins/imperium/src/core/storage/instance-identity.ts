// Идентичность экземпляра и защита от отката базы (ADR-0002 §5, ADR-0003 §3 п.2).
// Откат `data.db` ловится счётчиком поколения вне базы: kv хоста (`bb.db`) при восстановлении `data.db` не откатывается.
import type { KvPort } from "./kv-port.ts";
import { putMeta, readMeta, type MetaRecord, type MetaWriteContext } from "./meta.ts";
import type { QuarantineReason, SafeModeReason, SafeModeState } from "./safe-mode.ts";
import { storageFail, storageOk, type SqlReader, type StorageError, type StorageResult } from "./sql-port.ts";
import type { Tx, UnitOfWork } from "./unit-of-work.ts";

export type { KvPort } from "./kv-port.ts";
export const PERSIST_GEN_KV_KEY = "imperium.persist_gen";

export type { QuarantineReason } from "./safe-mode.ts";
export type StartupVerdict = { readonly status: "ok" } | { readonly status: "quarantined"; readonly reason: QuarantineReason };
/** Итог старта: при отказе записи `restored_from` ошибка не теряется (карантин при этом всё равно включён). */
export type StartupResult =
  | { readonly status: "ok" }
  | { readonly status: "quarantined"; readonly reason: QuarantineReason; readonly restoredFromError?: StorageError };

export interface IdentityDeps {
  /** Источник UUID (в ядре нет `node:crypto`; адаптер передаёт `crypto.randomUUID`). */
  readonly newId: () => string;
  readonly now: () => number;
  readonly createdBy: string;
}

function ensure(tx: Tx, key: string, make: () => string, ctx: MetaWriteContext): void {
  if (tx.get("SELECT 1 AS present FROM meta WHERE key = ?", [key]) === undefined) putMeta(tx, key, make(), ctx);
}

/** Создаёт идентичность один раз; повторный вызов ничего не меняет и возвращает ту же запись. */
export function initIdentity(uow: UnitOfWork, deps: IdentityDeps): StorageResult<MetaRecord> {
  const ctx = { now: deps.now(), createdBy: deps.createdBy };
  const written = uow.run((tx) => {
    ensure(tx, "instance_uuid", deps.newId, ctx);
    ensure(tx, "node_id", deps.newId, ctx);
    ensure(tx, "role", () => "standalone", ctx);
    ensure(tx, "persist_gen", () => "0", ctx);
    ensure(tx, "key_state", () => "ok", ctx);
  });
  if (!written.ok) return written;
  const meta = uow.read((rd: SqlReader) => readMeta(rd));
  if (!meta.ok) return meta;
  return meta.value === null ? storageFail("invalid_argument", "Идентичность не создана.", "identity_missing") : storageOk(meta.value);
}

const mirrorQueues = new WeakMap<KvPort, Promise<void>>();

/**
 * После коммита единицы работы, которая подняла `persist_gen` (порядок N-10: коммит → kv → внешний вызов).
 * Записи одного kv идут строго по очереди и зеркало не понижается: при гонке остаётся большее поколение.
 */
export function mirrorPersistGen(kv: KvPort, meta: Pick<MetaRecord, "instanceUuid" | "persistGen">, assertActive?: () => void): Promise<void> {
  const step = (mirrorQueues.get(kv) ?? Promise.resolve()).then(async () => {
    assertActive?.();
    const current = parseKvGen(await kv.get(PERSIST_GEN_KV_KEY));
    assertActive?.();
    if (current !== null && current.instance_uuid === meta.instanceUuid && current.gen >= meta.persistGen) return;
    await kv.set(PERSIST_GEN_KV_KEY, { instance_uuid: meta.instanceUuid, gen: meta.persistGen });
  });
  mirrorQueues.set(kv, step.catch(() => undefined));
  return step;
}

interface KvGen {
  readonly instance_uuid: string;
  readonly gen: number;
}
const parseKvGen = (v: unknown): KvGen | null => {
  if (typeof v !== "object" || v === null) return null;
  const { instance_uuid: id, gen } = v as Record<string, unknown>;
  if (typeof id !== "string" || typeof gen !== "number" || !Number.isInteger(gen) || gen < 0) return null;
  return { instance_uuid: id, gen };
};

interface Evaluation {
  readonly verdict: StartupVerdict;
  /** Поколение из kv, если оно прочитано. */
  readonly kvGen: number | null;
}

/** Недоступный kv (отказ `get`) — fail-closed: `kv_unreadable`, а не исключение при открытых воротах. */
async function evaluate(kv: KvPort, meta: MetaRecord): Promise<Evaluation> {
  let raw: unknown;
  try {
    raw = await kv.get(PERSIST_GEN_KV_KEY);
  } catch {
    return { verdict: { status: "quarantined", reason: "kv_unreadable" }, kvGen: null };
  }
  let kvGen: number | null = null;
  if (raw !== undefined) {
    const mirror = parseKvGen(raw);
    if (mirror === null) return { verdict: { status: "quarantined", reason: "kv_unreadable" }, kvGen: null };
    kvGen = mirror.gen;
    if (mirror.instance_uuid !== meta.instanceUuid) return { verdict: { status: "quarantined", reason: "instance_mismatch" }, kvGen };
    if (mirror.gen > meta.persistGen) return { verdict: { status: "quarantined", reason: "db_rollback_detected" }, kvGen };
  }
  if (meta.keyState === "key_missing") return { verdict: { status: "quarantined", reason: "key_missing" }, kvGen };
  return { verdict: { status: "ok" }, kvGen };
}

/**
 * Порядок причин (ADR-0002 §5): kv нечитаем → `kv_unreadable`; чужой экземпляр → `instance_mismatch`;
 * откат базы → `db_rollback_detected`; затем ключ → `key_missing`. (`meta_unreadable` и `identity_missing`
 * определяются раньше, при чтении `meta`.) Откат важнее ключа, потому что это потеря данных.
 * Пустой kv — первый запуск или очищенный kv: обнаружения нет (ограничение ADR-0002 §5).
 */
export async function checkStartupIdentity(kv: KvPort, meta: MetaRecord): Promise<StartupVerdict> {
  return (await evaluate(kv, meta)).verdict;
}

export interface StartupCheckDeps {
  /** Единица работы, созданная с `state.current` как `getSafeMode`: другой единицы работы для карантина нет. */
  readonly uow: UnitOfWork;
  readonly kv: KvPort;
  /** Единое состояние безопасного режима (то же, что читает `uow`). */
  readonly state: SafeModeState;
  readonly now: () => number;
  readonly createdBy: string;
  /**
   * Точка расширения P3A-06: перевод нетерминальных `mutating` строк `outbox` в `unknown`.
   * Вызывается при отказе проверки ДО включения состояния (после него запись запрещена), не более одного раза:
   * записи делаются через `tx` в одной единице работы с `restored_from` (при откате) или в своей.
   * Хук СИНХРОННЫЙ: вернувший `Promise` отвергается, единица откатывается целиком. Сбой хука откатывает его записи;
   * состояние включается в любом случае, ошибка пробрасывается. Если безопасный режим уже включён (например,
   * `schema_too_new`), хук не вызывается: перевод невозможен и не нужен (ADR-0002 §5).
   */
  readonly onQuarantine?: (reason: SafeModeReason, tx: Tx) => void;
}

/** Запись описывает этот же инцидент: те же причина и поколения (время обнаружения не сравнивается). */
function describesIncident(stored: string | null, kvGen: number | null, metaGen: number): boolean {
  if (stored === null) return false;
  try {
    const v = JSON.parse(stored) as Record<string, unknown>;
    return v.reason === "db_rollback_detected" && v.kv_gen === kvGen && v.meta_gen === metaGen;
  } catch {
    return false;
  }
}

/** Сбой хука карантина; отказ записи `restored_from` при этом не теряется. */
export type QuarantineHookFailure = Error & {
  readonly restoredFromError?: StorageError;
  /** Исключение (не `StorageError`) повторной записи `restored_from`, например SQLITE_BUSY. */
  readonly restoredFromException?: unknown;
};

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "object" && cause !== null && "message" in cause ? String((cause as { message: unknown }).message) : String(cause);

const isThenable = (v: unknown): boolean => typeof v === "object" && v !== null && typeof (v as { then?: unknown }).then === "function";

const ASYNC_HOOK = "Хук карантина должен быть синхронным: вернувший Promise отвергнут, записи единицы откатываются.";

type Attempt = { readonly kind: "ok" } | { readonly kind: "error"; readonly error: StorageError } | { readonly kind: "thrown"; readonly thrown: unknown };

/**
 * Старт: читает `meta`, сверяет с kv. Порядок при сбое проверки: обнаружили → в ОДНОЙ единице работы пишем
 * `restored_from` (при откате) и выполняем хук → включили состояние (`finally`: всегда, на любом пути).
 * Отказ записи `restored_from` не теряется (`restoredFromError` / `restoredFromException`).
 */
export async function runStartupIdentityCheck(deps: StartupCheckDeps): Promise<StartupResult> {
  const quarantine = async (reason: QuarantineReason, restoredFromDetail?: string): Promise<StartupResult> => {
    const ctx = { now: deps.now(), createdBy: deps.createdBy };
    const hook = deps.onQuarantine;
    const writeRestored = (tx: Tx): void => {
      if (restoredFromDetail !== undefined) putMeta(tx, "restored_from", restoredFromDetail, ctx);
    };
    const runHook = (tx: Tx): void => {
      const returned: unknown = hook?.(reason, tx);
      if (isThenable(returned)) {
        (returned as Promise<unknown>).then(undefined, () => undefined);
        throw new Error(ASYNC_HOOK);
      }
    };
    const attempt = (fn: (tx: Tx) => void): Attempt => {
      try {
        const r = deps.uow.run(fn);
        return r.ok ? { kind: "ok" } : { kind: "error", error: r.error };
      } catch (thrown) {
        return { kind: "thrown", thrown };
      }
    };
    let hookFailed: { readonly cause: unknown } | undefined;
    let restoredError: StorageError | undefined;
    let restoredThrown: { readonly thrown: unknown } | undefined;
    const noteHook = (a: Attempt): void => {
      if (a.kind === "error") hookFailed = { cause: a.error };
      else if (a.kind === "thrown") hookFailed = { cause: a.thrown };
    };
    const noteRestored = (a: Attempt): void => {
      if (a.kind === "error") restoredError = a.error;
      else if (a.kind === "thrown") restoredThrown = { thrown: a.thrown };
    };
    /** Записи при обнаружении: одна единица (`restored_from`, затем хук); при её отказе вторая часть пишется отдельно. */
    const persist = (): void => {
      if (deps.state.current() !== null) {
        // Безопасный режим уже включён (схема): запись и перевод невозможны и не нужны, хук не вызываем.
        if (restoredFromDetail !== undefined) noteRestored(attempt(writeRestored));
        return;
      }
      let hookReached = false;
      const joint = attempt((tx) => {
        writeRestored(tx);
        hookReached = hook !== undefined;
        runHook(tx);
      });
      if (joint.kind === "ok") return;
      if (hookReached) {
        noteHook(joint);
        if (restoredFromDetail !== undefined) noteRestored(attempt(writeRestored)); // откат единицы унёс и `restored_from`
      } else {
        noteRestored(joint);
        if (hook !== undefined) noteHook(attempt(runHook));
      }
    };
    /** Итог после включения режима: сначала отказ хука, затем исключение записи, затем результат. */
    const conclude = (): StartupResult => {
      if (hookFailed !== undefined) {
        const failure = hookFailed as { readonly cause: unknown };
        throw Object.assign(new Error(`Хук карантина не выполнен: ${messageOf(failure.cause)}`, { cause: failure.cause }), {
          ...(restoredError === undefined ? {} : { restoredFromError: restoredError }),
          ...(restoredThrown === undefined ? {} : { restoredFromException: (restoredThrown as { thrown: unknown }).thrown }),
        }) satisfies QuarantineHookFailure;
      }
      if (restoredThrown !== undefined) throw (restoredThrown as { thrown: unknown }).thrown;
      return restoredError === undefined ? { status: "quarantined", reason } : { status: "quarantined", reason, restoredFromError: restoredError };
    };
    try {
      persist();
    } finally {
      deps.state.enter(reason);
    }
    return conclude();
  };
  const read = deps.uow.read((rd: SqlReader) => readMeta(rd));
  if (!read.ok) return quarantine("meta_unreadable");
  if (read.value === null) return quarantine("identity_missing");
  const meta = read.value;
  const { verdict, kvGen } = await evaluate(deps.kv, meta);
  if (verdict.status === "ok") return verdict;
  if (verdict.reason !== "db_rollback_detected") return quarantine(verdict.reason);
  if (describesIncident(meta.restoredFrom, kvGen, meta.persistGen)) return quarantine(verdict.reason);
  const detail = JSON.stringify({ reason: verdict.reason, detected_at: deps.now(), kv_gen: kvGen, meta_gen: meta.persistGen });
  return quarantine(verdict.reason, detail);
}
