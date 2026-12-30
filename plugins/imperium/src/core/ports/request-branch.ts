import type { ScopeFile, ScopeProtection } from "../domain/card-scope.ts";
// К3 (T1575): ветка заявки, слияние работы карточек в неё и «влить итог». Всё git — на машине, где лежит репозиторий проекта
// (host-вход): ядро называет репозиторий, ключ заявки и ветки; имя ветки заявки выбирает host. Ветка заявки меняется в
// объектной базе и не выписывается ни в одной рабочей копии.
// Изменяющие вызовы можно повторять после неизвестного исхода: `open` отвечает существующей веткой, слияния — `already`.
import type { CopyChange } from "../domain/test-files.ts";
import type { AdapterError, CallOptions } from "./errors.ts";
import type { RepoRefusal } from "./repo-refusal.ts";

export type BranchError = AdapterError & { readonly repoRefusal?: RepoRefusal };
export type BranchResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: BranchError };

export interface RequestBranchTarget {
  readonly hostId: string;
  /** Каталог репозитория проекта на этой машине. */
  readonly repository: string;
  /** Ключ заявки: буквы, цифры, `-` и `_`. */
  readonly request: string;
}

/**
 * При конфликте, фильтре или негодном файле стадии ветка заявки остаётся на `head`. В `files` названы пути.
 */
export type MergeOutcome =
  | { readonly outcome: "merged" | "already"; readonly head: string }
  | { readonly outcome: "conflict" | "merge_filter_required" | "required_file_missing" | "required_file_unchanged" | "protected_paths"; readonly files: readonly string[]; readonly head: string };

/**
 * «Влить итог». `dirty` (изменены отслеживаемые файлы, в том числе скрытые от `status`, либо слияние затёрло бы
 * неотслеживаемый или игнорируемый), `busy` (другая ветка, ветка выписана дважды, идущая операция git), `conflict` и
 * `merge_filter_required` — рабочая копия владельца не тронута. `incomplete` — запись сорвалась, и вернуть прежнее удалось не
 * всё: `files` — что осталось изменённым. `author` — кто записан автором слияния (имя переданного автора либо «Империум»),
 * пусто — влил не плагин. `hooksSkipped` — в репозитории есть хуки, которые git запустил бы; плагин их не запускает.
 * `moved` — вершина ветки не та, что названа: ничего не влито, `head` — нынешняя.
 */
export type ResultOutcome =
  | { readonly outcome: "merged" | "already"; readonly head: string; readonly author: string; readonly hooksSkipped: boolean }
  | { readonly outcome: "busy" | "moved"; readonly head: string }
  | { readonly outcome: "dirty" | "conflict" | "merge_filter_required" | "incomplete"; readonly files: readonly string[]; readonly head: string };

/** Влит ли названный коммит в ветку по умолчанию; кто автор и были ли хуки — только если влил сам плагин. */
export interface ResultMerged {
  readonly merged: boolean;
  readonly author: string;
  readonly hooksSkipped: boolean;
}

/**
 * `clean` — фиксировать нечего; `busy` — в копии идёт операция git; `merge_filter_required` — у изменённых файлов фильтр.
 * `nested_repository` (`files` — каталоги со своим репозиторием, `app/`) и `conflict_markers` (`files` — неслитые или с метками
 * конфликта) — коммита нет, карточка возвращается автору.
 */
export type CommitOutcome =
  /** `skipped` — что в копии осталось вне ветки и проект это не игнорирует; `stripped` — служебное машины, не взятое в ветку. */
  | { readonly outcome: "committed" | "clean" | "busy"; readonly head: string; readonly skipped?: { readonly paths: readonly string[]; readonly count: number }; readonly stripped?: readonly string[] }
  | { readonly outcome: "merge_filter_required" | "nested_repository" | "conflict_markers" | "excluded_only"; readonly files: readonly string[]; readonly head: string };

/** Кого записать автором: имя и почта из git владельца. */
export interface CommitAuthor {
  readonly name: string;
  readonly email: string;
}

export interface ThreadWorkspace {
  readonly environmentId: string;
  readonly hostId: string;
  readonly path: string;
  /** `null` — хост ветку не называет. */
  readonly branch: string | null;
}

/** Отказ host — `AdapterRejected` с причиной в `originalDetail`. */
export interface SpecialistEvidence {
  readonly runHead: string;
  readonly base: string;
  readonly diff: string;
}

export interface RequestBranchPort {
  /** Доказательство чистоты копии и компактный дифф сданного коммита до передачи работы. */
  specialistEvidence?(target: RequestBranchTarget, path: string, head: string): Promise<BranchResult<SpecialistEvidence>>;
  /** Создаёт ветку заявки от коммита; уже есть — отвечает её вершиной и не переставляет. */
  open(target: RequestBranchTarget, base: string, options?: CallOptions): Promise<BranchResult<{ readonly branch: string; readonly head: string; readonly created: boolean }>>;
  /** Слияние в ветку заявки; у обсуждения берутся только материалы этой заявки, без истории копии. */
  merge(target: RequestBranchTarget, source: string, options?: CallOptions & { readonly discussion?: { readonly requiredFile?: string }; readonly protection?: ScopeProtection }): Promise<BranchResult<MergeOutcome>>;
  /**
   * Имя и почта из git копии владельца обычным порядком; не заданы — `null`. Зовут один раз, при «Отдать в работу», до пуска
   * агентов, и хранят в заявке: настройки репозитория агентам доступны на запись.
   */
  author(target: RequestBranchTarget, options?: CallOptions): Promise<BranchResult<CommitAuthor | null>>;
  /**
   * «Влить итог»: ветка заявки в ветку по умолчанию `into` в рабочей копии владельца, локально, без push. `author` — из
   * `author`; `null` — «Империум». `shown` — коммит, который видел владелец: вливается ровно он, и только пока он вершина
   * ветки (`moved` иначе). Уже влитый отвечает `already`, что бы ни стало с веткой.
   */
  mergeResult(target: RequestBranchTarget, into: string, author: CommitAuthor | null, shown?: string, options?: CallOptions & {
    readonly ticket?: string;
    readonly remainingMs?: number;
  }): Promise<BranchResult<ResultOutcome>>;
  /** Чтение: в ветке ли по умолчанию уже этот коммит. Идёт в очереди репозитория — после начатого слияния. */
  resultMerged(target: RequestBranchTarget, into: string, commit: string, options?: CallOptions): Promise<BranchResult<ResultMerged>>;
  /** Вершина ветки заявки; `null` — ветки нет. */
  head(target: RequestBranchTarget, options?: CallOptions): Promise<BranchResult<string | null>>;
  /** Записывает один файл в ветку заявки коммитом; тот же текст — прежняя вершина. */
  put(target: RequestBranchTarget, path: string, text: string, message: string, author: CommitAuthor | null, options?: CallOptions & { readonly resultBase?: string }): Promise<BranchResult<{ readonly head: string }>>;
  /**
   * Что копия треда (`path`) несёт в работу сверх коммита `since`, с тем же отбором служебных файлов, что при фиксации.
   * Для `submittedHead` читается зафиксированная сдача и исключается совпавшее с веткой заявки.
   */
  /** Git-снимок сдачи для бюджета правок. */
  cardScope(target: RequestBranchTarget, head: string, inherited?: string, options?: CallOptions): Promise<BranchResult<readonly ScopeFile[]>>;
  changes(target: RequestBranchTarget, path: string, since: string, options?: CallOptions & { readonly submittedHead?: string }): Promise<BranchResult<readonly CopyChange[]>>;
  workspaceOf(threadId: string, options?: CallOptions): Promise<BranchResult<ThreadWorkspace>>;
  /** Чтение: ветка копии треда — и когда самой копии уже нет. `null` — хост ветку не называет. */
  branchOf(threadId: string, options?: CallOptions): Promise<BranchResult<string | null>>;
  /** Чтение: есть ли в ветке `source` коммиты сверх ветки `base` (`null` — ветки заявки). Нет одной из них — нет. */
  ahead(target: RequestBranchTarget, source: string, base: string | null, options?: CallOptions): Promise<BranchResult<boolean>>;
  /**
   * Фиксация в рабочей копии треда (`path` из `workspaceOf`); хуки не запускаются. Новое служебное снимается, кроме
   * точных путей из `keep`. `since` — исходная вершина производной копии, например копии тестировщика.
   */
  commit(target: RequestBranchTarget, path: string, message: string, author: CommitAuthor | null, keep: readonly string[], options?: CallOptions & { readonly since?: string }): Promise<BranchResult<CommitOutcome>>;
}
