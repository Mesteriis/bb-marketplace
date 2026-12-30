// P6A-04: типы входов ядра. Отсутствие ответа и пустой ответ — разные значения.
import { describe, expect, it } from "vitest";
import { readAnswer } from "./ports.ts";
import { z } from "zod";

const List = z.array(z.string());

describe("readAnswer", () => {
  it("пустой подтверждённый список — это ответ", () => {
    expect(readAnswer(List, { ok: true, value: [] })).toEqual([]);
  });

  it.each([undefined, null, { ok: false }, { ok: true }, { ok: "true", value: [] }, { value: [] }, [], { ok: true, value: "x" }])("%j — ответа нет", (source) => {
    expect(readAnswer(List, source)).toBeUndefined();
  });
});
