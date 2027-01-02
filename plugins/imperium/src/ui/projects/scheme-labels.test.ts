import { expect, it } from "vitest";
import { placeSchemeLabels, schemeViewport } from "./scheme-labels.ts";

const line = (a: string, b: string, x: number, y: number, endX: number, endY: number, count = 90, back = 2) =>
  ({ a, b, count, back, points: [{ x, y }, { x: endX, y: endY }] });

it("вертикальная метка не накрывает соседние линии, а тесные рёбра остаются без числа", () => {
  const main = line("a", "b", 50, 0, 50, 120);
  const neighbor = line("c", "d", 62, 0, 62, 120);
  const short = line("e", "f", 100, 30, 100, 68);
  const room = line("g", "h", 130, 120, 330, 120);
  const labels = placeSchemeLabels([main, neighbor, short, room], [main, short, room], []);
  expect(labels).toEqual([{ line: room, text: "90 / 2", x: 230, y: 120, width: 50 }]);
});

it("при пересечении сдвигает цифру на тот же отрезок", () => {
  const main = line("a", "b", 0, 50, 240, 50, 12, 0);
  const crossing = line("c", "d", 120, 20, 120, 80);
  const labels = placeSchemeLabels([main, crossing], [main], []);
  expect(labels).toEqual([{ line: main, text: "12", x: 90, y: 50, width: 22 }]);
});

it("метка вертикальной линии у края помещается в рамку без сдвига от выбора", () => {
  expect(schemeViewport({ width: 100, height: 120, nodes: [], lines: [
    line("a", "b", 12, 0, 12, 120),
  ] })).toEqual({ x: -15, y: -2, width: 117, height: 124 });
});
