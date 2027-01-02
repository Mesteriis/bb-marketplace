// К5 (T1575): что стадия конвейера и поручение проверки добавляют к поручению исполнителя. Источник собирает корень
// композиции; нет источника или значения — раздела в поручении нет.

import type { TestRequirements } from "./test-requirements.ts";

/** Задача, вердикт по которой поручен этому назначению (`authority.review_tasks`). */
export interface VerdictSubject {
  readonly taskId: string;
  readonly title: string;
  /** Ревизия задачи на момент пуска: вердикт называет её. */
  readonly rev: number;
}

export interface PlanReviewBrief {
  readonly table: string;
  readonly flags: readonly string[];
  readonly flagLines: readonly string[];
  readonly omitted: number;
  readonly reference: readonly string[];
}

/** Что проверяет проверяющая работа: по этому поручение строится другим — «проверь чужую», а не «сделай задачу». */
export interface ReviewBrief {
  readonly checker?: string;
  readonly planCheck?: PlanReviewBrief;
  readonly checked?: string;
  readonly subjectId: string;
  /** Ветка заявки: изменения автора — разница с ней. */
  readonly branch: string;
  /** Название стадии и файл, который она сдаёт: у карточек стадии без плана это и есть поручение автора. */
  readonly stage: string;
  readonly output?: string;
  /** Что поручали автору, его команды проверки и критерии. */
  readonly what?: string;
  readonly commands: readonly string[];
  readonly criteria: readonly string[];
  /** Что из копии автора не вошло в ветку и чего автор не проверил. */
  readonly notes?: readonly string[];
  readonly requirements?: Pick<TestRequirements, "path" | "covers" | "related" | "levels">;
}

export interface StageBrief {
  /** Данные для самостоятельной проверки версии, без отчётов предыдущих стадий. */
  readonly live?: { readonly head: string; readonly requirements: string; readonly passport: string };
  readonly checker?: string;
  readonly review?: ReviewBrief;
  /** Сдача текстом без файла и коммита. */
  readonly textOnly?: true;
  readonly changeAnalysis?: true;
  /** Что делает и чего не делает роль этой работы — слова Империума. */
  readonly duties?: readonly string[];
  /** Кто вернул карточку конвейером; нет — замечание писал владелец. */
  readonly returnedBy?: string;
  /** Названия прочих карточек плана: их часть заявки исполнитель этой карточки не делает. */
  readonly others?: readonly string[];
  /** Карточка заявки: её название, критерии и тексты пишет модель — в поручении они идут данными, а не разметкой. */
  readonly quoted?: boolean;
  /** Заголовок, который сформировал конвейер. Название карточки при этом остаётся на доске. */
  readonly heading?: string;
  /** Пути материалов и сдачи считаются данными. */
  readonly quotedPaths?: true;
  /** Файл с текстом заявки целиком в ветке заявки: в поручение длинный текст входит только началом. */
  readonly requestFile?: string;
  readonly instructions?: string;
  /** Дифф, вывод и вердикты прежней попытки. В поручении это цитируемые данные. */
  readonly priorAttemptData?: string;
  /** Короткий список мест, которые агент перепроверяет независимо. */
  readonly reviewFindings?: string;
  readonly projectRules?: string;
  readonly projectRuleExamples?: string;
  readonly projectRuleFiles?: readonly string[];
  readonly projectMap?: string;
  readonly architectureScheme?: string;
  readonly projectMapBlocks?: readonly string[];
  /** Справка к идее из ревью. Пустая строка всё равно отмечает источник. */
  readonly reviewReference?: string;
  readonly reviewReferenceFiles?: readonly string[];
  /** Ожидаемые пути из плана, цитируются как данные. */
  readonly scopeData?: string;
  /** Файлы прежних стадий заявки: пути от корня рабочей копии. */
  readonly materials?: readonly string[];
  /** Уже разрешённые пути итогов прошлых заявок, от корня рабочей копии. */
  readonly pastResults?: readonly string[];
  /** Файл, который сдаёт стадия. */
  readonly output?: string;
  /** Пояснение владельца при «Отдать в работу»: только тем, кто задаёт ход заявке, — аналитику, архитектору, техлиду. */
  readonly explanation?: string;
  /** Формат этого файла, когда его разбирает код: слова Империума. */
  readonly format?: string;
  /** Команды проверки из плана: их запускает Империум, не исполнитель. */
  readonly commands?: readonly string[];
  /** Ветка заявки: рабочая копия создаётся от неё. */
  readonly branch?: string;
  /** Правила Империума исполнителю: его слова, а не данные заявки, поэтому идут вне блоков. */
  readonly rules?: readonly string[];
  /** Режим разрешений стадии; нет — действует настройка пуска. */
  readonly permissionMode?: "accept-edits" | "auto" | "full";
  readonly subjects?: readonly VerdictSubject[];
  /** Главный тред заявки: пуск идёт его подтредом; нет — тред без родителя. */
  readonly mainThreadId?: string;
}

/** `{run}` в пути файла стадии (`produces`, K1) — идентификатор заявки, то есть кампании. */
export const inRun = (path: string, runId: string): string => path.replaceAll("{run}", runId);

/** Куда шаг конвейера кладёт текст заявки целиком: путь от корня рабочей копии. */
export const requestFile = (runId: string): string => inRun("docs/imperium/{run}/request.md", runId);

/** Содержимое этого файла: текст заявки и пояснение владельца, когда оно есть. */
export const requestBody = (text: string, prompt: string | null): string =>
  (prompt === null ? `${text}\n` : `${text}\n\n## Пояснение владельца\n\n${prompt}\n`);

/** Чем поручение карточки заявки отличается от поручения обычной задачи; `undefined` — задача не карточка. */
export const cardBrief = (runId: string | undefined): Pick<StageBrief, "quoted" | "requestFile"> =>
  (runId === undefined ? {} : { quoted: true, requestFile: requestFile(runId) });

export const MAP_BRIEF_BYTES = 8192;

export type StageBriefPort<Reader> = (reader: Reader, input: {
  readonly taskId: string; readonly assignmentId: string; readonly projectId: string; readonly bindingId: string; readonly hostId: string;
}) => StageBrief | undefined;

/** Обёртка относится к машине поручения, а проверка — к коммиту предмета. */
export function withChecker(brief: StageBrief | undefined, checker: string | undefined): StageBrief | undefined {
  if (checker === undefined) return brief;
  if (brief?.review !== undefined) return { ...brief, review: { ...brief.review, checker } };
  return { ...brief, checker };
}
