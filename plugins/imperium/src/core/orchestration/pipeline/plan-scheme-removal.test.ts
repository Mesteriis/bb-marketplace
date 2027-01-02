import { expect, it } from "vitest";
import { parsePlan } from "./plan-file.ts";

it("при снятом предложении принимает план с прежней ссылкой и убирает её", () => {
  const text = '{"cards":[{"key":"a","title":"Задача","what":"Сделать","after":[],"commands":["go test ./..."],"schemeChanges":["block:api"]}]}';
  const plan = parsePlan(text, {
    core: { call: () => ({ edges: [] }) }, maxCards: 10, roles: ["developer"], schemeChanges: null,
  });
  expect(plan).toMatchObject({ ok: true, cards: [{ key: "a" }] });
  expect(plan.ok && plan.cards[0]).not.toHaveProperty("schemeChanges");
});
