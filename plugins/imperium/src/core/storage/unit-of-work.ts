// Единица работы (C-STO-1, ADR-0002 §2, ADR-0003): одна транзакция порта, условное обновление по `rev`.
import { safeModeError, type SafeModeReason } from "./safe-mode.ts";
import {
  SqlConstraintError, SqlReadOnlyError, TxAbortedError, storageFail, storageOk, type RunResult, type SqlParams, type SqlPort, type SqlReader, type SqlValue,
  type StorageResult,
} from "./sql-port.ts";

const IDENT = /^[a-z_][a-z0-9_]*$/;

export interface RevisionUpdate {
  readonly table: string;
  readonly key: { readonly column: string; readonly value: SqlValue };
  /** Ревизия, которую видел вызывающий. */
  readonly rev: number;
  /** Новые значения колонок; `rev` растёт сам, его в `set` передавать нельзя. */
  readonly set: Readonly<Record<string, SqlValue>>;
}

export interface Tx extends SqlReader {
  run(sql: string, params?: SqlParams): RunResult;
  /** `UPDATE t SET …, rev=rev+1 WHERE key=? AND rev=?`; ноль изменённых строк = конфликт, единица откатывается. */
  updateByRev(update: RevisionUpdate): void;
}

export interface UnitOfWork {
  /** Всё или ничего. Исключения вызывающего откатывают единицу и пробрасываются. В безопасном режиме — отказ `safe_mode`. */
  run<T>(fn: (tx: Tx) => T): StorageResult<T>;
  /** Чтение доступно и в безопасном режиме. */
  read<T>(fn: (reader: SqlReader) => T): T;
}

class RevisionConflict extends Error {}
/**
 * Отказ записи по неверным входным данным: брошенный внутри `run`, откатывает единицу работы целиком, а `run` возвращает
 * `invalid_argument` с `reason` (journal, command-log: ADR-0003 §1 — запись домена не фиксируется без события).
 */
export class InvalidArgument extends Error {
  readonly reason: string | undefined;
  constructor(message: string, reason?: string) {
    super(message);
    this.reason = reason;
    poisonOpenUnits(this);
  }
}

/**
 * «Отравление» единицы работы (P3A-05 N-3, P3A-06 R-01): отказ журнала или команды, брошенный внутри `run`, помечает
 * открытые единицы, и `run` откатывает их, даже если обработчик перехватил исключение или проигнорировал `Result`
 * вложенной `run`. Обработчик синхронный, поэтому стек открытых единиц однозначен: отказ принадлежит самой внутренней
 * (верхней) единице и тем внешним, что работают в той же транзакции, то есть над тем же портом. Единицы других портов
 * и баз не затрагиваются.
 *
 * Правило контракта: пометка ставится при СОЗДАНИИ `InvalidArgument` (отказ `appendEvent` бросается не через методы `tx`,
 * привязать его к единице иначе нельзя). Поэтому создавайте `InvalidArgument` только чтобы бросить его: созданный,
 * но не брошенный, он тоже отравит открытые единицы своей базы. Вне `run` создание ни на что не влияет.
 */
interface UnitState {
  readonly port: SqlPort;
  poison: InvalidArgument | undefined;
}
const openUnits: UnitState[] = [];
function poisonOpenUnits(error: InvalidArgument): void {
  const top = openUnits[openUnits.length - 1];
  if (top === undefined) return;
  for (const unit of openUnits) if (unit.port === top.port) unit.poison ??= error;
}

/** Диагностика: число открытых единиц работы процесса (внутри обработчика ≥ 1; вне любых `run` — 0). */
export function openUnitCount(): number {
  return openUnits.length;
}

/** Объект транзакции использован после завершения единицы работы: запись и чтение отвергаются. */
export class TxClosedError extends Error {
  override readonly name = "TxClosedError";
  readonly code = "tx_closed";
  constructor() {
    super("Единица работы уже завершена: объект транзакции нельзя использовать после её окончания.");
  }
}

/** Обработчик единицы работы или чтения вернул промис: транзакция и читатель не переживают вызов. */
export class InvalidHandlerError extends Error {
  override readonly name = "InvalidHandlerError";
  readonly code = "invalid_argument";
  constructor() {
    super("Обработчик должен быть синхронным: транзакция и читатель не переживают вызов run/read.");
  }
}

/** Гасит отклонение отвергнутого промиса: продолжение после await упадёт на закрытом объекте и не должно стать необработанным. */
function disarm(value: unknown): void {
  (value as PromiseLike<unknown>).then(undefined, () => undefined);
}

const isThenable = (v: unknown): boolean =>
  typeof v === "object" && v !== null && typeof (v as { then?: unknown }).then === "function";

/**
 * Единица работы — ровно одна транзакция порта (ADR-0002 §2): операторы управления транзакцией внутри неё отвергаются
 * ещё до порта. Иначе обработчик мог бы закрыть транзакцию сам, а ядро выдало бы это за автооткат SQLite (T138 F-1).
 */
function assertNoTransactionControl(sql: string): void {
  const head = sql.replace(/^(?:\s+|;|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, "");
  if (/^(begin|commit|end|rollback|savepoint|release)\b/i.test(head)) {
    throw new InvalidArgument("Управлять транзакцией внутри единицы работы нельзя: она одна и принадлежит ядру.");
  }
  // PRAGMA (defer_foreign_keys, foreign_keys и прочие) меняют правила фиксации транзакции: единице работы они недоступны (P3A-06b, T283 S-01).
  // Ведущий EXPLAIN [QUERY PLAN] тоже запрещён целиком: SQLite применяет флаговые PRAGMA уже при подготовке оператора,
  // так что `EXPLAIN PRAGMA …` меняет флаги соединения без исполнения (T331 R-01). Ядру EXPLAIN не нужен.
  if (/^(?:pragma|explain)\b/i.test(head)) {
    throw new InvalidArgument("PRAGMA и EXPLAIN внутри единицы работы запрещены: настройки соединения принадлежат ядру.");
  }
  // Внешние файлы и расширения (P3A-06c, T323 N-1): подключить файл, снять копию в обход порта копии или загрузить расширение
  // обработчик не может. Копию и её проверку выполняет узкий порт копии (P8-02), минуя Tx. Ведущий EXPLAIN уже отвергнут выше.
  if (/^(?:attach|detach|vacuum)\b/i.test(head)) {
    throw new InvalidArgument("ATTACH, DETACH и VACUUM внутри единицы работы запрещены: внешние файлы подключает только порт копии.");
  }
  if (callsLoadExtension(sql)) {
    throw new InvalidArgument("load_extension внутри единицы работы запрещён: расширения не загружаются.");
  }
}

/**
 * Вызов `load_extension` — функция внутри SELECT, а не ведущее слово (P3A-06c, T323 N-1). Разбор лексический: строковые
 * литералы `'…'` и комментарии пропускаются, идентификатор в `"…"`, `` `…` `` и `[…]` читается по содержимому; отказ —
 * идентификатор `load_extension` (без учёта регистра), за которым после пробелов и комментариев идёт «(».
 */
function callsLoadExtension(sql: string): boolean {
  let i = 0;
  const n = sql.length;
  const skipBlank = (from: number): number => {
    let j = from;
    for (;;) {
      if (/\s/.test(sql[j] ?? "")) j += 1;
      else if (sql.startsWith("--", j)) {
        const e = sql.indexOf("\n", j);
        j = e < 0 ? n : e + 1;
      } else if (sql.startsWith("/*", j)) {
        const e = sql.indexOf("*/", j + 2);
        j = e < 0 ? n : e + 2;
      } else return j;
    }
  };
  while (i < n) {
    const c = sql[i] as string;
    if (c === "'") {
      i += 1;
      while (i < n && !(sql[i] === "'" && sql[i + 1] !== "'")) i += sql[i] === "'" ? 2 : 1;
      i += 1;
    } else if (c === "-" && sql[i + 1] === "-") {
      i = skipBlank(i);
    } else if (c === "/" && sql[i + 1] === "*") {
      i = skipBlank(i);
    } else if (c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      let name = "";
      while (j < n && !(sql[j] === close && (close === "]" || sql[j + 1] !== close))) {
        name += sql[j];
        j += close === "]" || sql[j] !== close ? 1 : 2;
      }
      i = j + 1;
      if (name.toLowerCase() === "load_extension" && sql[skipBlank(i)] === "(") return true;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j] as string)) j += 1;
      if (sql.slice(i, j).toLowerCase() === "load_extension" && sql[skipBlank(j)] === "(") return true;
      i = j;
    } else i += 1;
  }
  return false;
}

/** В режиме чтения допустимы только SELECT/WITH (после пробелов и комментариев); остальное — отказ ещё до порта. */
function assertReadSql(sql: string): void {
  const head = sql.replace(/^(?:\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, "").slice(0, 8).toLowerCase();
  if (!/^(select|with)\b/.test(head)) throw new SqlReadOnlyError("В режиме чтения разрешены только запросы SELECT.");
  if (callsLoadExtension(sql)) throw new SqlReadOnlyError("В режиме чтения load_extension запрещён.");
}

/** `getSafeMode` вызывается на каждую запись: состояние может смениться (например, обнаружен откат базы). */
export function createUnitOfWork(port: SqlPort, getSafeMode: () => SafeModeReason | null): UnitOfWork {
  const makeTx = (isOpen: () => boolean): Tx => {
    const live = () => {
      if (!isOpen()) throw new TxClosedError();
    };
    return {
      run: (sql, params) => (live(), assertNoTransactionControl(sql), port.run(sql, params)),
      get: (sql, params) => (live(), assertNoTransactionControl(sql), port.get(sql, params)),
      all: (sql, params) => (live(), assertNoTransactionControl(sql), port.all(sql, params)),
      updateByRev(update) {
        live();
        const { table, key, rev, set } = update;
        const columns = Object.keys(set);
        const bad = [table, key.column, ...columns].find((n) => !IDENT.test(n));
        if (bad !== undefined) throw new InvalidArgument(`Недопустимое имя «${bad}» в условном обновлении.`);
        if (columns.length === 0) throw new InvalidArgument("В условном обновлении нет изменяемых колонок.");
        if (columns.includes("rev") || columns.includes(key.column)) {
          throw new InvalidArgument("Ревизия и ключ не изменяются через `set`.");
        }
        const assignments = [...columns.map((c) => `${c} = ?`), "rev = rev + 1"].join(", ");
        const result = port.run(`UPDATE ${table} SET ${assignments} WHERE ${key.column} = ? AND rev = ?`, [
          ...columns.map((c) => set[c] as SqlValue),
          key.value,
          rev,
        ]);
        if (result.changes === 0) throw new RevisionConflict(`${table}.${String(key.value)}: ревизия ${rev} устарела`);
      },
    };
  };
  return {
    run<T>(fn: (tx: Tx) => T): StorageResult<T> {
      const mode = getSafeMode();
      if (mode !== null) return safeModeError(mode);
      let open = true;
      const tx = makeTx(() => open);
      const unit: UnitState = { port, poison: undefined };
      openUnits.push(unit);
      try {
        return storageOk(
          port.transaction(() => {
            const value = fn(tx);
            if (isThenable(value)) {
              disarm(value);
              throw new InvalidArgument(new InvalidHandlerError().message);
            }
            // Проглоченный отказ: данные уже частично записаны, фиксировать их нельзя.
            if (unit.poison !== undefined) throw unit.poison;
            return value;
          }),
        );
      } catch (error) {
        if (error instanceof RevisionConflict) {
          return storageFail(
            "conflict",
            "Запись уже изменена кем-то другим: ваша версия устарела. Обновите данные и повторите действие.",
          );
        }
        if (error instanceof InvalidArgument) return storageFail("invalid_argument", error.message, error.reason);
        if (error instanceof TxAbortedError) {
          return storageFail(
            "transaction_aborted",
            "База данных отменила операцию, изменения не сохранены. Повторите действие.",
            error.message,
          );
        }
        if (error instanceof SqlConstraintError) {
          return storageFail("constraint_violation", "Запись нарушает ограничение схемы данных и не сохранена.", error.message);
        }
        throw error;
      } finally {
        open = false;
        const at = openUnits.lastIndexOf(unit);
        if (at >= 0) openUnits.splice(at, 1);
      }
    },
    read<T>(fn: (reader: SqlReader) => T): T {
      const prior = port.get<{ query_only: number }>("PRAGMA query_only")?.query_only ?? 0;
      port.run("PRAGMA query_only = 1");
      let open = true;
      const live = () => {
        if (!open) throw new TxClosedError();
      };
      try {
        const value = fn({
          get: (sql, params) => (live(), assertReadSql(sql), port.get(sql, params)),
          all: (sql, params) => (live(), assertReadSql(sql), port.all(sql, params)),
        });
        if (isThenable(value)) {
          disarm(value);
          throw new InvalidHandlerError();
        }
        return value;
      } finally {
        open = false;
        port.run(`PRAGMA query_only = ${prior}`);
      }
    },
  };
}
