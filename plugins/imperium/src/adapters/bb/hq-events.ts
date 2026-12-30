// P5-02: разбор события `message.dispatched` (SDK 0.6.255, `entry: ThreadQueuedMessage`) в факт сообщения Штаба. Берётся
// отправка, а не постановка в очередь: строку очереди можно править и снять. Подписку подключает P5-02b.
// Текст — недоверенные данные: в журнал не попадает ни при каком отказе разбора.
import { z } from "zod";
import type { HqMessageFact } from "../../core/planning/intake/intake.ts";
import { safeLog, type AdapterLog } from "./events.ts";

const UNREADABLE = "event message.dispatched skipped: unreadable payload";

const PartSchema = z
  .object({ type: z.string(), text: z.unknown().optional(), visibility: z.unknown().optional() })
  .refine((part) => part.type !== "text" || typeof part.text === "string");

const EventSchema = z.object({
  entry: z.object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    createdAt: z.number(),
    initiator: z.enum(["user", "agent", "system"]),
    origin: z.enum(["app", "cli", "plugin", "sdk"]).nullable(),
    originPluginId: z.string().nullable(),
    senderThreadId: z.string().nullable(),
    content: z.array(PartSchema),
  }),
});

/** Только слова пользователя: части `agent-only` и нетекстовые не входят; текст не обрезается. */
const textOf = (parts: readonly z.infer<typeof PartSchema>[]): string =>
  parts.filter((part) => part.type === "text" && part.visibility !== "agent-only").map((part) => part.text).join("\n");

function read(payload: unknown, nodeId: string): HqMessageFact | null {
  try {
    const parsed = EventSchema.safeParse(payload);
    if (!parsed.success) return null;
    const { id, content, ...entry } = parsed.data.entry;
    return { nodeId, messageId: id, ...entry, text: textOf(content) };
  } catch {
    return null; // бросающий геттер и подобное
  }
}

/** `null` — событие не той формы: факта нет, в журнале фиксированная строка. Не бросает. */
export function parseHqMessage(payload: unknown, nodeId: string, log: AdapterLog): HqMessageFact | null {
  const fact = read(payload, nodeId);
  if (fact === null) safeLog(log)(UNREADABLE);
  return fact;
}
