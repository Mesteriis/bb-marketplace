// P3C-06 (T736-03): генераторы идентификаторов — время и байты снаружи, резерва и счётчиков нет.
import { describe, expect, it } from "vitest";
import { createCommandIds, createEntityIds } from "./ids.ts";

/** Источник отдаёт заданные ответы по порядку и запоминает размеры обращений. */
function source(...answers: readonly number[]) {
  const sizes: number[] = [];
  const bytes = (size: number) => {
    const fill = answers[sizes.length];
    sizes.push(size);
    if (fill === undefined) throw new Error("source exhausted");
    return new Uint8Array(size).fill(fill);
  };
  return { bytes, sizes };
}

describe("идентификаторы строк (ULID)", () => {
  it("время 0, ответы ff и 00 — два известных значения за два обращения по 10 байт", () => {
    const { bytes, sizes } = source(0xff, 0x00);
    const next = createEntityIds(() => 0, bytes);
    expect([next(), next()]).toEqual(["0000000000ZZZZZZZZZZZZZZZZ", "00000000000000000000000000"]);
    expect(sizes).toEqual([10, 10]);
  });

  it("одинаковые байты источника — одинаковый идентификатор: последовательного резерва нет", () => {
    const next = createEntityIds(() => 1, source(0, 0).bytes);
    expect([next(), next()]).toEqual(["00000000010000000000000000", "00000000010000000000000000"]);
  });

  it("сбой источника выходит наружу", () => {
    expect(() => createEntityIds(() => 0, source().bytes)()).toThrow("source exhausted");
  });

  it("негодное время — отказ, а не идентификатор", () => {
    expect(() => createEntityIds(() => -1, source(0).bytes)()).toThrow("invalid_id");
  });

  it("без источника берёт системные случайные байты", () => {
    const next = createEntityIds(() => 0);
    const [a, b] = [next(), next()];
    expect(a).toMatch(/^0000000000[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(a).not.toBe(b);
  });
});

describe("идентификаторы команд (UUIDv7)", () => {
  it("время и байты источника — известное значение", () => {
    const { bytes, sizes } = source(0xff);
    expect(createCommandIds(() => 1, bytes)()).toBe("00000000-0001-7fff-bfff-ffffffffffff");
    expect(sizes).toEqual([10]);
  });
});
