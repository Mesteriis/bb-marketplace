import { describe, expect, it } from "vitest";
import { BLOCKED_KEYS } from "../../core/i18n/keys/blocked.ts";
import { BLOCKED_RU } from "./ru/blocked.ts";

describe("ru labels of area blocked", () => {
  it("есть подпись у каждого ключа области и нет лишних", () => {
    expect(Object.keys(BLOCKED_RU).sort()).toEqual([...BLOCKED_KEYS].sort());
  });
  it("подписи — непустой русский текст, законченное предложение, без служебных слов хоста", () => {
    for (const [key, text] of Object.entries(BLOCKED_RU)) {
      expect(text.trim().length, key).toBeGreaterThan(20);
      expect(text, key).toMatch(/[а-яё]/i);
      expect(text, key).toMatch(/\.$/);
      expect(text, key).not.toMatch(/experimental_|undefined|\[object/);
    }
  });
  it("RR-01: текст B2 обещает ровно то, что делает зонд — режим только чтения и блокировку запусков", () => {
    expect(BLOCKED_RU["blocked.threads_read_missing"]).toBe("Сверка с BB невозможна: хост не отдаёт список и события тредов. Плагин стартует в режиме только чтения, запуски заблокированы.");
  });
  it("литеральные подписи двух опорных ключей (ADR-0004 §3 B15, B7)", () => {
    expect(BLOCKED_RU["blocked.mcp_gateway_missing"]).toBe("Защищённый набор MCP недоступен: хост не поддерживает подключение MCP-серверов к агентам. Остальные функции работают.");
    expect(BLOCKED_RU["blocked.storage_missing"]).toBe("Хранилище плагина недоступно: хост не предоставляет базу данных. Плагин работает в безопасном режиме, записи нет.");
  });
  it("правило R06 принятого ru.test.ts: нет латинских слов из трёх и более букв, кроме MCP (повторено для области до её регистрации)", () => {
    for (const [key, text] of Object.entries(BLOCKED_RU)) {
      expect(/\b(?!MCP\b)[A-Za-z]{3,}\b/.test(text.replace(/\{[^}]*\}/g, "")), key).toBe(false);
    }
  });
});
