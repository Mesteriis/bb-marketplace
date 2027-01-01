// P7-14: форма наблюдения хоста для проверки файла — только данные. Наблюдение собирает адаптер до команды, решает по нему
// чистый код качества в транзакции. Значений клиента здесь нет.
import { z } from "zod";
import type { CheckDigest, PreviousFailures } from "../domain/check-digest.ts";

export const MAX_FILE_BYTES = 1_048_576;

/** Ответ хоста на одно чтение файла с диска рабочей копии. */
export type FileAnswer =
  | {
    readonly kind: "content";
    /** Путь из ответа: у ссылки внутри корня это путь ссылки. */
    readonly path: string;
    readonly content: string;
    readonly contentEncoding: string;
    readonly sha256: string;
    readonly sizeBytes: number;
  }
  /** Отпечаток или размер ответа не от этого содержимого: доверять нельзя ни тому, ни другому. */
  | { readonly kind: "inconsistent" }
  /** Подтверждённое отсутствие (`ENOENT`). */
  | { readonly kind: "missing" }
  /** Отказ по иной причине, обрыв или предел ожидания: содержимое неизвестно. */
  | { readonly kind: "failed" };

/** Одно чтение: чем спрошено и что отвечено. */
export interface ObservedRead {
  readonly hostId: string;
  readonly rootPath: string;
  readonly answer: FileAnswer;
}

/** Чем кончилась одна команда проверки на host (К4). */
export interface CommandRun {
  readonly command: string;
  /** `null` — не запустилась, снята по сроку или сигналом. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** Конец вывода обоих потоков. */
  readonly tail: string;
  /** Сколько команда шла на host; 0 — не запускалась. */
  readonly durationMs: number;
  /** Нет самой программы команды на машине: судить о работе не по чему. */
  readonly missing?: boolean;
  readonly digest?: CheckDigest;
}

export interface ObservedCriterion {
  /** Есть только у критерия-команды; `null` — не запускалась (приёмка не запускает) или нечем. */
  readonly run?: CommandRun | null;
  readonly criterionId: string;
  readonly version: number;
  /** Путь критерия, относительный. */
  readonly path: string;
  /** `null` — не читался: рабочей копии нет. */
  readonly read: ObservedRead | null;
}

export interface ObservedEnvironment {
  readonly environmentId: string;
  readonly hostId: string;
  readonly path: string;
}

/** Host ответил, но версии своей ОС не назвал (D1392): доказательство пишется, версия в нём — эта. */
export const UNKNOWN_HOST_VERSION = "unknown";

/** Версии окружения проверки; `null` — взять неоткуда (D925). */
export interface ObservedVersions {
  readonly bb_version: string | null;
  readonly sdk_version: string | null;
  readonly host_version: string | null;
}

export const KeptCopySchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  files: z.array(z.string().min(1)).min(1),
});
export type KeptCopy = z.output<typeof KeptCopySchema>;

export interface CardCopy {
  /** Коммит, на котором шла проверка; `null` — копии нет. */
  readonly commit: string | null;
  /** `copy_changed` — вершина есть лишь в копии с изменённым отслеживаемым. */
  readonly refusal: "copy_missing" | "copy_changed" | null;
}

export interface CheckObservation {
  readonly commandId: string;
  readonly attemptId: string;
  readonly threadId: string;
  /** Host попытки из базы на момент подготовки. */
  readonly attemptHostId: string;
  /** Номер последнего запуска задачи на момент подготовки; 0 — запусков не было. */
  readonly lastRunNo: number;
  /** `null` — окружения треда либо пути рабочей копии нет. */
  readonly environment: ObservedEnvironment | null;
  readonly criteria: readonly ObservedCriterion[];
  readonly versions: ObservedVersions;
  /** Только у карточки заявки: из какой вершины шла проверка, либо почему подходящей копии нет. */
  readonly copy?: CardCopy;
  readonly previousFailures?: readonly PreviousFailures[];
  /** Снимок перед восстановлением копии карточки. */
  readonly keptCopy?: KeptCopy;
  /** Отпечаток состояния рабочей копии: читается, только когда есть критерии-команды; `null` — не прочитан. */
  readonly workspace?: string | null;
  /** Признак двойника хоста; живой адаптер ставит `false`. */
  readonly simulated: boolean;
  readonly startedAt: number;
  readonly finishedAt: number;
}
