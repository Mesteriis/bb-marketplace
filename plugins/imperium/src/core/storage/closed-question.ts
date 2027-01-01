// P7-08b (D886, D913): вопросы сверки, которые пишутся без списка известных значений. Фраза — из перечня ниже, подстановки в
// ней — только идентификаторы и числа, подробности — закрытый набор полей. Всё иное — обычный текст: без списка это отказ.
// Иначе отказ откатил бы переход попытки и остановку той же единицей.
import { z } from "zod";
import { isClosedId } from "./closed-id.ts";

/** `{id}` — идентификатор, `{ids}` — идентификаторы через запятую, `{n}` — число. */
const PHRASES: readonly string[] = [
  "orchestration.reconcile_stuck",
  "orchestration.spawn_uncertain",
  "orchestration.late_thread_ownership",
  "orchestration.thread_gone.{id}",
  "Найдено несколько тредов одного запуска, порядок создания не определить. Выберите тред вручную.",
  "Найдено несколько тредов одного запуска: оставлен ранний, остальные остановлены и архивируются. Проверьте результат.",
  "Тред запуска найден не на записанном узле: исправьте запись host или остановите тред.",
  "Исход запуска неизвестен: тред не найден после окна сверки, повтор запрещён. Определите результат вручную.",
  "Тред запуска был виден, но больше не читается как тред этого запуска: повтор запрещён. Определите результат вручную.",
  "Доставка сообщения в тред не подтверждена, повтор запрещён. Определите результат вручную.",
  "На хосте обнаружен тред, заявляющий этот запуск, но его метаданные не прошли проверку: привязать, считать подделкой или отменить?",
  "На хосте обнаружен тред, заявляющий этот запуск, но его метаданные не прошли проверку: привязать, считать подделкой или отменить? Показаны не все треды: {n} из {n}.",
  "Возможный дубликат запуска. Проверьте треды: {ids}.",
];

const ID = "[A-Za-z0-9._:-]{1,200}";
const SLOTS: Readonly<Record<string, string>> = { id: ID, ids: `${ID}(?:, ${ID})*`, n: "[0-9]{1,9}" };

/** Чётные части — дословный текст фразы, нечётные — имена подстановок. */
const pattern = (phrase: string): RegExp =>
  new RegExp(`^${phrase.split(/\{(ids|id|n)\}/).map((part, at) => (at % 2 === 1 ? SLOTS[part] : part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))).join("")}$`);

const PATTERNS = PHRASES.map(pattern);

const id = z.string().regex(new RegExp(`^${ID}$`));
const questionDetail = z.strictObject({
  attemptId: id, dispatchId: id, outboxId: id, threadId: id, recordedHostId: id.nullable(), code: id, reason: id, sideEffecting: z.boolean(),
  newAttempt: z.boolean(),
  threadIds: z.array(id), threads: z.array(id), thread: z.strictObject({ nodeId: id, threadId: id }),
}).partial();

export const isClosedQuestion = (code: string, text: string, detail: unknown): boolean =>
  isClosedId(code) && PATTERNS.some((known) => known.test(text)) && questionDetail.safeParse(detail).success;
