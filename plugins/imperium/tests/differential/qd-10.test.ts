import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { statusLabel, type TaskStatusInput } from "../../src/ui/i18n/status-label.ts";

import * as translator from "../../src/ui/i18n/translator.ts";

const translate = translator.t;
const translations = vi.spyOn(translator, "t");

function observe(input: unknown[]) {
  const [phase, availability, executionState, blockReason, reviewComplete, evidenceComplete] = input;
  const task = Object.freeze({ phase, availability, executionState, blockReason, reviewComplete, evidenceComplete });
  const reads: string[] = [];
  translations.mockImplementation((key, params) => {
    reads.push(key);
    return translate(key, params);
  });
  try {
    const value = statusLabel(new Proxy(task as TaskStatusInput, {
      get(target, key) { reads.push(String(key)); return Reflect.get(target, key); },
    }));
    return { reads, value };
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    return { reads, error: [e.constructor.name, e.message] };
  }
}

function product(axes: unknown[][]) {
  return axes.reduce<unknown[][]>((rows, axis) => rows.flatMap(row => axis.map(x => [...row, x])), [[]]);
}

it("T585-01: phase проверяется раньше availability", () => {
  expect(observe(["bad", "invalid", "none", null, false, false])).toStrictEqual({
    reads: ["phase"], error: ["Error", "statusLabel: неизвестное значение phase «bad»"],
  });
});

// 2cfe20443, data-schema §0b.2. Индексы в словаре трасс идут в порядке
// декартова произведения осей, последняя ось меняется быстрее остальных.
const golden: { axes: unknown[][]; traces: unknown[]; indices: number[] } = JSON.parse(readFileSync(new URL("./qd-10.golden.json", import.meta.url), "utf8"));

it("QD-10: все сочетания статусов и нарушений, включая порядок чтений", () => {
  const inputs = product(golden.axes);
  expect(inputs).toHaveLength(91728);
  const traces = golden.traces.map(trace => JSON.stringify(trace));
  inputs.forEach((input, i) => {
    const actual = JSON.stringify(observe(input));
    const expected = traces[golden.indices[i]];
    if (actual !== expected) expect(actual, JSON.stringify(input)).toBe(expected);
  });
  expect(golden.indices).toHaveLength(inputs.length);
});
