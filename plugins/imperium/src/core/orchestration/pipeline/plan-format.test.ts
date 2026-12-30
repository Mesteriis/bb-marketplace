// Формат plan.json в поручении техлида (T1575): то, что сказано словами, совпадает с тем, что принимает разбор.
import { beforeAll, describe, expect, it } from "vitest";
import { startGraphCore } from "../../../../tests/support/rust-graph.ts";
import { PLAN_CARD, parsePlan } from "./plan-file.ts";
import { planFormat } from "./plan-format.ts";

let core: Awaited<ReturnType<typeof startGraphCore>>;
beforeAll(async () => { core = await startGraphCore(); }, 120_000);

const ROLES = [{ id: "imperium-developer", name: "Разработчик" }, { id: "imperium-tester", name: "Тестировщик" }];
const format = planFormat({ maxCards: 36, roles: ROLES });
const sample = /```json\n([\s\S]*?)\n```/.exec(format)![1]!;
const FIELDS = ["after", "commands", "estimate", "key", "label", "role", "title", "what"];

describe("формат plan.json в поручении", () => {
  it("образец из двух карточек со связью проходит настоящий разбор", () => {
    const parsed = parsePlan(sample, { core, maxCards: 36, roles: ROLES.map((role) => role.id) });
    expect(parsed).toMatchObject({ ok: true });
    const cards = parsed.ok ? parsed.cards : [];
    expect(cards).toHaveLength(2);
    expect(cards[1]!.after).toEqual([cards[0]!.key]);
  });

  it("каждое поле схемы разбора названо своей строкой и есть в образце", () => {
    expect(Object.keys(PLAN_CARD.shape).sort()).toEqual(["after", "commands", "covers", "estimate", "key", "label", "paths", "role", "schemeChanges", "title", "what"]);
    // `paths` необязательно: описано словами, в образце его нет.
    for (const field of [...FIELDS, "paths"]) expect(format).toMatch(new RegExp(`^- \`${field}\` — `, "m"));
    const used = (JSON.parse(sample) as { cards: object[] }).cards.flatMap((card) => Object.keys(card));
    expect([...new Set(used)].sort()).toEqual(FIELDS);
  });

  it("называет только изменения предлагаемой схемы и сохраняет старую подсказку", () => {
    const words = planFormat({ maxCards: 36, roles: ROLES, schemeChanges: ["block:api"] });
    expect(words).toContain('- `schemeChanges` — необязательный массив изменений схемы, которые выполняет карточка. Доступны только ключи: ["block:api"].');
    expect(format).not.toContain("schemeChanges");
  });

  it("добавляет covers и путь только для принятой редакции", () => {
    const words = planFormat({ maxCards: 36, roles: ROLES, requirements: { ids: ["R1", "R2"], path: "docs/requirements.md" } });
    const text = /```json\n([\s\S]*?)\n```/.exec(words)![1]!;
    expect(words).toContain("Принятые требования: R1, R2. Проверь их содержание в `docs/requirements.md`.");
    expect(JSON.parse(text).cards.map((item: { covers: string[] }) => item.covers)).toEqual([["R1"], ["R1", "R2"]]);
    expect(format).not.toContain("covers");
  });

  it("предел карточек и роли — те, что переданы; пределы полей — пределы разбора", () => {
    expect(format).toContain("от 1 до 36 карточек");
    expect(format).toContain("Лишние поля");
    expect(format).toContain("`imperium-developer` (Разработчик)");
    expect(format).toContain("`imperium-tester` (Тестировщик)");
    for (const words of ["до 64 знаков", "до 200 знаков", "до 5000 знаков", "до 80 знаков", "от 1 до 10 строк", "вместе до 1000 знаков", "без переносов строк"]) expect(format).toContain(words);
  });

  it("одна роль — выбирать не из чего: образец всё равно разбирается", () => {
    const one = planFormat({ maxCards: 2, roles: [ROLES[0]!] });
    const text = /```json\n([\s\S]*?)\n```/.exec(one)![1]!;
    expect(parsePlan(text, { core, maxCards: 2, roles: ["imperium-developer"] })).toMatchObject({ ok: true });
    expect(one).not.toContain("imperium-tester");
  });

  it("называет фактические проверки по индексу в обоих форматах", () => {
    const verify = [{ kind: "commands" }, { kind: "agent", role: "imperium-reviewer", model: {
      provider_id: "claude-code", model_id: "reviewer",
    } }] as const;
    for (const researchRun of [undefined, "c1"]) {
      const words = planFormat({ maxCards: 10, roles: ROLES, researchRun, verify });
      expect(words).toContain("verify[0] — команды карточки");
      expect(words).toContain("verify[1] — проверка роли `imperium-reviewer`");
      expect(words).toContain("от 1 до 31536000");
      expect(words).toContain('"estimate"');
    }
  });
});
