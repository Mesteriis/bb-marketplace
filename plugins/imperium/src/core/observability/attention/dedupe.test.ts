// P6B-07 (1), (2): идентификатор вопроса и повтор ключа. Ожидания — литералы карточки.
import { describe, expect, it } from "vitest";
import { questionIdOf, sameQuestion } from "./dedupe.ts";

const row = () => ({
  campaign_id: "c1", addressee: "owner", text: "Продолжать?", options_json: "{}", recommendation: null,
  blocks_json: '["t1"]', expires_policy: '{"at":20}', created_by: "owner",
});

describe("ключ вопроса", () => {
  it("идентификатор — ask: и канонический JSON пары", () => {
    expect(questionIdOf("c1", "k")).toBe('ask:["c1","k"]');
  });

  it("пары с одинаковой склейкой различаются", () => {
    expect(questionIdOf("c1:", "k")).not.toBe(questionIdOf("c1", ":k"));
  });

  it("совпадает при том же входе и авторе, даже если вопрос уже отвечен", () => {
    const answered = { ...row(), status: "answered", rev: 2 };
    expect(sameQuestion(answered, row())).toBe(true);
  });

  it.each(["campaign_id", "addressee", "text", "options_json", "recommendation", "blocks_json", "expires_policy", "created_by"] as const)(
    "иное поле %s — другой вопрос", (field) => {
      expect(sameQuestion(row(), { ...row(), [field]: "иное" })).toBe(false);
    });
});
