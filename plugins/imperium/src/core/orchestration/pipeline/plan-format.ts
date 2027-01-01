// Формат `plan.json` словами для поручения техлида (T1575): поля и их пределы — из схемы разбора, роли и предел карточек —
// из версии заявки. Без этого техлид формата не знает, а искать его в исходниках Империума ему негде и незачем.
import { COMMAND_LIMITS } from "../../domain/pipeline-commands.ts";
import { KEY_CHARS, PLAN_CARD, PLAN_LIMITS } from "./plan-file.ts";
import { MAX_ESTIMATE_SECONDS } from "./plan-estimates.ts";
import type { VerifyStep } from "./types.ts";
import { RESEARCH_REPORTS, reportCommand, reportOutput, SCOUT_ROLE } from "./research.ts";
import { inRun } from "../../ports/stage-brief.ts";
import { RESEARCH_LABEL } from "./builtin-new-project.ts";

export interface FormatRole {
  readonly id: string;
  readonly name?: string | undefined;
}

export interface FormatContext {
  /** Сколько карточек плана помещается в заявку. */
  readonly maxCards: number;
  /** Роли стадии исполнения; первая — по умолчанию. */
  readonly roles: readonly FormatRole[];
  readonly researchRun?: string;
  readonly verify?: readonly VerifyStep[];
  readonly requirements?: { readonly path: string; readonly hasLevels?: true; readonly ids: readonly string[] };
  readonly schemeChanges?: readonly string[] | undefined;
}

/** Доска показывает область над названием карточки. */
const LABELS = "Бэкенд, Интерфейс, Данные, Файлы, Тесты, Сборка, Документы, Интеграция";

const named = ({ id, name }: FormatRole): string => (name ? `\`${id}\` (${name.replace(/[\r\n\u2028\u2029`]+/g, " ")})` : `\`${id}\``);

function roleWords([first, ...others]: readonly FormatRole[]): string {
  const base = `необязательно: без него карточку делает ${named(first!)}.`;
  if (others.length === 0) return `${base} Других ролей нет.`;
  const tester = others.some((role) => role.id === "imperium-tester") ? " (тестировщику — карточка из одних тестов)" : "";
  return `${base} Есть ещё только ${others.map(named).join(", ")}: называй другую, лишь когда карточка целиком — её работа${tester}.`;
}

/** Тип требует строки на каждое поле схемы: новое поле без слов не соберётся. */
const fields = (roles: readonly FormatRole[]): Record<Exclude<keyof typeof PLAN_CARD.shape, "covers" | "schemeChanges">, string> => ({
  key: `обязательно: латиница в нижнем регистре, цифры, \`-\` и \`_\`, начинается с буквы или цифры, до ${KEY_CHARS} знаков; в плане не повторяется.`,
  title: `обязательно: название карточки на доске, до ${PLAN_LIMITS.title} знаков.`,
  what: `обязательно: поручение исполнителю — что сделать и в каких файлах, до ${PLAN_LIMITS.what} знаков. Из заявки он делает только названное здесь.`,
  label: `укажи у каждой карточки: область одним словом из набора: ${LABELS}; до ${PLAN_LIMITS.label} знаков.`,
  role: roleWords(roles),
  after: `обязательно (\`[]\`, если ждать нечего): ключи карточек этого плана, после приёмки которых можно начинать, не больше ${PLAN_LIMITS.after}; круги и неизвестные ключи отклоняются.`,
  paths: "необязательно: ожидаемые файлы или каталоги от корня репозитория. Хватит нескольких мест, новые файлы можно указать каталогом.",
  commands: `обязательно, от 1 до ${COMMAND_LIMITS.count} строк, вместе до ${COMMAND_LIMITS.total} знаков. Строка — одна команда оболочки (\`&&\` и \`|\` можно) без переносов строк; запускается из корня чистой копии без ввода (\`CI=1\`); ненулевой код — не прошла.`,
  estimate: "оценка для прогноза. Укажи author, verify и finish по правилам ниже. Пропуск оценки сам по себе план не отклоняет.",
});

const exampleEstimate = (verify: readonly VerifyStep[]) => ({
  author: [60, 120, 300], verify: verify.map(() => [10, 20, 40]), finish: [1, 2, 5],
});

function stepWords(step: VerifyStep): string {
  switch (step.kind) {
    case "commands": return "команды карточки";
    case "quality": return "проверка качества";
    case "agent": return `проверка роли \`${step.role}\``;
  }
}

function estimateWords(verify: readonly VerifyStep[]): string {
  const steps = verify.map((step, index) => `- verify[${index}] — ${stepWords(step)}`);
  return [
    "Для каждой карточки заполни все три части estimate. Каждая тройка — [минимум, наиболее вероятное, максимум] для модели, а не обещание срока.",
    `Все значения — целые секунды от 1 до ${MAX_ESTIMATE_SECONDS} по возрастанию, равенства допустимы.`,
    "author — первый авторский шаг от начала попытки до сдачи без остановок. finish — слияние и приёмка после проверок.",
    "В estimate не включай очереди, остановки, ответы владельца или повторные попытки.",
    steps.length ? "verify — по одной тройке на каждую проверку в этом порядке:" : "Проверок нет, укажи verify: [].",
    ...steps,
  ].join("\n");
}

/** Две карточки со связью: образец обязан проходить разбор (это проверяет тест). */
const sample = (role: string, verify: readonly VerifyStep[], requirements?: FormatContext["requirements"]): string => JSON.stringify({
  cards: [
    { key: "list-api", title: "Список записей: сервер", what: "Обработчики списка и их тесты в server/list/.", label: "Бэкенд", after: [], commands: ["npm ci && npm test -- server/list"], estimate: exampleEstimate(verify),
      ...(requirements ? { covers: requirements.ids.slice(0, 1) } : {}) },
    { key: "list-page", title: "Список записей: страница", what: "Страница списка поверх этих обработчиков и её тесты в web/list/.", label: "Интерфейс", role, after: ["list-api"], commands: ["npm ci && npm test -- web/list"], estimate: exampleEstimate(verify),
      ...(requirements ? { covers: requirements.ids } : {}) },
  ],
}, null, 2);

function researchFormat(runId: string, verify: readonly VerifyStep[]): string {
  const cards = RESEARCH_REPORTS.map(({ role, key, title }) => ({
    key, title, role, label: RESEARCH_LABEL,
    what: `Проведи исследование по своей роли. Отчёт: ${inRun(reportOutput(role)!, runId)}.`,
    after: role === SCOUT_ROLE ? ["code"] : [], commands: [reportCommand(runId, role)],
    estimate: exampleEstimate(verify),
  }));
  return [
    "Запиши чистый JSON с четырьмя карточками. В каждой дополни поручение конкретным вопросом из заявки и ответа владельца.",
    "Три первые карточки независимы. Разведчик начинает после приёмки местного поиска, даже если собственных решений не найдено.",
    "В каждом отчёте нужны заполненные строки «Охват: …» и «Вывод: …». Команды проверяют их из корня копии.",
    `\`\`\`json\n${JSON.stringify({ cards }, null, 2)}\n\`\`\``,
    estimateWords(verify),
  ].join("\n\n");
}

function coversWords({ path, ids, hasLevels }: NonNullable<FormatContext["requirements"]>): string {
  return [
    `Принятые требования: ${ids.join(", ")}. Проверь их содержание в \`${path}\`.`,
    hasLevels
      ? "- `covers` — номера требований, которые закрывает карточка. Пустое покрытие вспомогательной карточки и пересечения параллельных путей объяснит ревьюер."
      : "- `covers` — обязательный массив номеров требований, которые закрывает карточка. Для вспомогательной работы укажи [].",
    "Распредели по плану все номера. Один номер может быть у нескольких карточек, внутри каждой карточки перечисляй его один раз.",
  ].join("\n");
}

export function planFormat({ maxCards, roles, researchRun, verify = [], requirements, schemeChanges }: FormatContext): string {
  if (researchRun !== undefined) return researchFormat(researchRun, verify);
  return [
    `Формат \`plan.json\` — чистый JSON без комментариев: объект с одним полем \`cards\`, в нём от 1 до ${maxCards} карточек. Лишние поля — и в объекте, и в карточке — отклоняются вместе со всем планом.`,
    `\`\`\`json\n${sample(roles[0]!.id, verify, requirements)}\n\`\`\``,
    "Образец показывает только форму: названия, файлы и команды бери из своей задачи.",
    `Поля карточки:\n${Object.entries(fields(roles)).map(([field, words]) => `- \`${field}\` — ${words}`).join("\n")}`,
    estimateWords(verify),
    ...(requirements ? [coversWords(requirements)] : []),
    ...(schemeChanges?.length ? [`- \`schemeChanges\` — необязательный массив изменений схемы, которые выполняет карточка. Доступны только ключи: ${JSON.stringify(schemeChanges)}.`] : []),
  ].join("\n\n");
}
