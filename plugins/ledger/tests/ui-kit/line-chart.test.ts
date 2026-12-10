import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { chartGeometry, LineChart } from "../../src/ui/kit/line-chart.ts";
import { elements } from "./tree.ts";

const ticks = ["0", "1000000", "2000000", "3000000", "4000000"].map(minor => ({ minor, label: minor }));
const size = { width: 400, height: 200 };
const points = (values: (string | null)[]) => values.map((minor, index) => ({ label: `М${index}`, minor }));

test("four points: one line across the width and its area down to zero", () => {
  assert.deepEqual(chartGeometry(points(["1000000", "2000000", "2000000", "3000000"]), ticks, size), {
    lines: ["M0 150L133.3 100L266.7 100L400 50"],
    areas: ["M0 150L133.3 100L266.7 100L400 50L400 200L0 200Z"],
    marks: [{ x: 0, y: 150 }, { x: 133.3, y: 100 }, { x: 266.7, y: 100 }, { x: 400, y: 50 }],
  });
});

test("a month without a value breaks the line; a lone point is a mark without a line", () => {
  const broken = chartGeometry(points(["1000000", "2000000", null, "2000000", "3000000"]), ticks, size);
  assert.deepEqual(broken.lines, ["M0 150L100 100", "M300 100L400 50"]);
  assert.equal(broken.marks.length, 4);
  const lone = chartGeometry(points(["1000000", null, "2000000", "3000000"]), ticks, size);
  assert.deepEqual(lone.lines, ["M266.7 100L400 50"]);
  assert.deepEqual(lone.marks[0], { x: 0, y: 150 });
});

test("a scale below zero: the area closes on the zero line, not on the bottom", () => {
  const low = ["-2000000", "-1000000", "0", "1000000", "2000000"].map(minor => ({ minor, label: minor }));
  assert.deepEqual(chartGeometry(points(["1000000", "-1000000"]), low, size).areas, ["M0 50L400 150L400 100L0 100Z"]);
});

const series = { points: points(["1000000", null, "3000000"]), figure: "", caption: "", ticks };

test("the chart: a drawing hidden from a screen reader and a table with the same values", () => {
  const all = elements(h(LineChart, { label: "Прогноз", series, empty: "Нечего рисовать", format: minor => `${minor} у.е.` }));
  assert.deepEqual([all[0].type, all[0].props["aria-label"]], ["figure", "Прогноз"]);
  assert.equal(all.filter(node => node.type === "svg").length, 1);
  assert.equal(all.find(node => node.props.className === "ledger-line-plot")?.props["aria-hidden"], true);
  assert.deepEqual(all.filter(node => node.type === "td").map(node => node.text), ["1000000 у.е.", "нет данных", "3000000 у.е."]);
  assert.deepEqual(all.filter(node => node.type === "th" && node.props.scope === "row").map(node => node.text), ["М0", "М1", "М2"]);
});

test("nothing to draw: one line of text, no drawing and no table", () => {
  const all = elements(h(LineChart, { label: "Прогноз", series: { ...series, points: [], ticks: [] }, empty: "Нечего рисовать", format: String }));
  assert.deepEqual(all.filter(node => node.type === "p").map(node => node.text), ["Нечего рисовать"]);
  assert.equal(all.filter(node => node.type === "svg" || node.type === "table").length, 0);
});
