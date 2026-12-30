import { describe, expect, it, vi } from "vitest";
import { advanceUsage, emptyUsage } from "../../core/context/measure/usage.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { readThreadUsage } from "./pipeline-thread-reads.ts";

const scope = { kind: "turn", turnId: "turn-1" };
const tokens = (seq: number, total: number) => ({
  threadId: "th", seq, createdAt: seq, scope, type: "thread/tokenUsage/updated",
  data: { providerThreadId: "session", tokenUsage: { total: { inputTokens: total, cachedInputTokens: 0, outputTokens: 0, totalTokens: total } } },
});
const windowEvent = { threadId: "th", seq: 403, createdAt: 403, scope, type: "thread/contextWindowUsage/updated",
  data: { contextWindowUsage: { usedTokens: 700, modelContextWindow: 1000, estimated: true, snapshot: { model: "actual" } } } };
const sdk = (list: unknown) => ({ threads: { events: { list } } }) as TransportsContext["bb"]["sdk"];
const initial = advanceUsage(emptyUsage("th"), { kind: "compact", seq: 200, at: 200 });
const firstPage = Array.from({ length: 100 }, (_, i) => tokens(201 + i, 100 + i));

describe("чтение расхода из журнала BB", () => {
  it("дочитывает страницы 100 и 1, сохраняет последнее показание, повтор seq не складывает", async () => {
    const list = vi.fn().mockResolvedValueOnce(firstPage).mockResolvedValueOnce([tokens(404, 145)]);
    const signal = new AbortController().signal;
    expect(await readThreadUsage(sdk(list), "codex", initial, signal)).toMatchObject({
      cursor: 404, tokens: { seq: 404, total: { input: 145, cacheWrite: 0, cacheRead: 0, output: 0, total: 145 } },
    });
    expect(list.mock.calls.map(([args]) => [args.afterSeq, args.order, args.limit, args.signal])).toEqual([
      [200, "asc", 100, signal], [300, "asc", 100, signal],
    ]);
  });

  it.each(["отказ", "повтор"] as const)("вторая страница: %s оставляет прежний снимок", async (failure) => {
    const list = vi.fn().mockResolvedValueOnce(firstPage);
    if (failure === "отказ") list.mockRejectedValueOnce(new Error("BB"));
    else list.mockResolvedValue(firstPage);
    await expect(readThreadUsage(sdk(list), "codex", initial, new AbortController().signal)).rejects.toThrow();
    expect(initial.cursor).toBe(200);
    expect(initial.tokens).toBeNull();
  });

  it("читает окно независимо и исключает события после завершения заявки", async () => {
    const list = vi.fn().mockResolvedValue([tokens(400, 100), windowEvent, tokens(404, 150)]);
    expect(await readThreadUsage(sdk(list), "codex", initial, new AbortController().signal, 403)).toMatchObject({
      cursor: 403, tokens: { seq: 400, total: { total: 100 } },
      window: { seq: 403, used: 700, capacity: 1000, estimated: true, model: "actual" },
    });
  });

  it("отмечает пропуск, когда единственное показание пришло после закрытия", async () => {
    const list = vi.fn().mockResolvedValue([tokens(404, 150)]);
    expect(await readThreadUsage(sdk(list), "codex", initial, new AbortController().signal, 403)).toMatchObject({
      cursor: 200, tokens: null, gaps: ["missing"],
    });
  });

  it.each([{ ...tokens(404, 1), threadId: "foreign" }, { ...tokens(404, 1), seq: -1 }])(
    "не продвигает курсор при неподтверждённом треде или позиции", async (row) => {
      const list = vi.fn().mockResolvedValue([row]);
      await expect(readThreadUsage(sdk(list), "codex", initial, new AbortController().signal)).rejects.toThrow();
      expect(initial.cursor).toBe(200);
    },
  );

  it("пропускает повреждённое показание и сохраняет следующий достоверный расход", async () => {
    const list = vi.fn().mockResolvedValue([{ ...tokens(401, 1), scope: {} }, tokens(402, -1), tokens(404, 145)]);
    expect(await readThreadUsage(sdk(list), "codex", initial, new AbortController().signal)).toMatchObject({
      cursor: 404, tokens: { seq: 404, total: { total: 145 } }, gaps: ["invalid_reading"],
    });
  });
});
