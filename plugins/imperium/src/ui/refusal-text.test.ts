// T1523: отказ `preflight_unverified` называет владельцу каждый недостающий источник и что с ним сделать.
import { describe, expect, it } from "vitest";
import { APPLICATION_RU } from "./i18n/ru/application.ts";
import { refusalReason } from "./refusal-text.ts";

const t = (key: string): string => (APPLICATION_RU as Record<string, string>)[key] ?? key;
const refusal = (sources: string) => ({ code: "preflight_unverified" as const, i18n_key: "error.preflight_unverified", params: { preflight: "preflight_unverified", sources }, retryable: false });
const said = (sources: string) => refusalReason(t, refusal(sources) as never, "неизвестно");

const HEAD = "проверка перед пуском не получила всех данных. ";

describe("отказ проверки перед пуском", () => {
  it.each([
    ["models", "BB не отдал список моделей провайдера: проверьте вход в провайдера и раздел моделей в BB и повторите"],
    ["executablePresent", "BB не сообщил, установлен ли Claude Code: проверьте раздел обновлений BB и повторите"],
    ["catalog", "BB не отдал навыки, привязанные к агенту: проверьте раздел навыков BB и повторите"],
    ["bindings", "Привязки навыков агента не прочитаны: опубликуйте агента заново"],
    ["mcp", "Подключения MCP агента не прочитаны: проверьте их в профиле агента и повторите"],
    ["launch", "Нет сведений о среде машины за этот запуск плагина: проверьте блок «Среда» и перезагрузите плагин"],
    ["actions", "Права исполнителя над задачей не прочитаны: проверьте роль агента и повторите"],
    ["bundle", "Пакет поручения не собран: проверьте контракт и требования кампании"],
    ["capacity", "Неизвестно, есть ли свободное место для запуска: повторите позже"],
    ["isolation", "Нет сведений об изоляции среды, а агент требует принудительную: выберите другую машину или агента"],
  ])("%s", (source, words) => {
    expect(said(source)).toBe(`${HEAD}${words}`);
  });

  it("несколько источников — все по порядку", () => {
    expect(said("executablePresent,capacity")).toBe(`${HEAD}BB не сообщил, установлен ли Claude Code: проверьте раздел обновлений BB и повторите. Неизвестно, есть ли свободное место для запуска: повторите позже`);
  });

  it("без перечня и с чужим именем — общий текст, без кода в нём", () => {
    const plain = "проверка перед пуском не получила всех данных";
    expect(refusalReason(t, { ...refusal(""), params: {} } as never, "неизвестно")).toBe(plain);
    expect(said("/Users/x")).toBe(plain);
  });
});
