import { createElement as h } from "react";

export interface LinePoint { label: string; minor: string | null }
export interface LineTick { minor: string; label: string }

const round = (value: number) => Math.round(value * 10) / 10;

/**
 * The drawing of a line over a grid: a path per unbroken run of points, its area down to the zero line, and a mark per
 * point. A point without a value breaks the line; a lone point is a mark only.
 */
export function chartGeometry(points: readonly LinePoint[], ticks: readonly LineTick[], size: { width: number; height: number }) {
  const low = Number(ticks[0]?.minor ?? 0);
  const high = Number(ticks.at(-1)?.minor ?? 0);
  const span = high - low || 1;
  const y = (minor: number) => round(size.height - (minor - low) / span * size.height);
  const x = (index: number) => round(points.length > 1 ? index * size.width / (points.length - 1) : size.width / 2);
  const zero = y(Math.min(high, Math.max(low, 0)));
  const marks = points.flatMap((point, index) => point.minor === null ? [] : [{ x: x(index), y: y(Number(point.minor)), index }]);
  const runs: (typeof marks)[] = [];
  for (const mark of marks) {
    const last = runs.at(-1);
    if (last && last.at(-1)!.index === mark.index - 1) last.push(mark);
    else runs.push([mark]);
  }
  const drawn = runs.filter(run => run.length > 1);
  const path = (run: typeof marks) => run.map((mark, index) => `${index ? "L" : "M"}${mark.x} ${mark.y}`).join("");
  return {
    lines: drawn.map(path),
    areas: drawn.map(run => `${path(run)}L${run.at(-1)!.x} ${zero}L${run[0].x} ${zero}Z`),
    marks: marks.map(({ x: left, y: top }) => ({ x: left, y: top })),
  };
}

const view = { width: 400, height: 160 };
const noData = "нет данных";

/** A line of values by period with a soft area: the drawing is hidden from a screen reader, a table says the same. */
export function LineChart({ label, series, compare, legend, empty, format }: {
  label: string;
  series: { points: readonly LinePoint[]; ticks: readonly LineTick[] };
  /** A second line over the same grid and periods (a scenario beside the base): no area, its own marks. */
  compare?: { label: string; points: readonly LinePoint[] };
  /** The main line's name in the legend and the table; shown with a second line. */
  legend?: string;
  /** One line shown when there is nothing to draw. */
  empty: string;
  /** The text of a value in the table. */
  format(minor: string): string;
}) {
  if (!series.points.some(point => point.minor !== null) || !series.ticks.length) {
    return h("figure", { className: "ledger-line-chart", "aria-label": label }, h("p", { className: "ledger-line-empty" }, empty));
  }
  const { lines, areas, marks } = chartGeometry(series.points, series.ticks, view);
  const second = compare && chartGeometry(compare.points, series.ticks, view);
  const mainName = legend ?? label;
  const percent = (value: number, whole: number) => `${round(value / whole * 100)}%`;
  return h("figure", { className: "ledger-line-chart", "aria-label": label },
    h("div", { className: "ledger-line-plot", "aria-hidden": true },
      h("div", { className: "ledger-line-axis" }, [...series.ticks].reverse().map(tick => h("span", { key: tick.minor }, tick.label))),
      h("div", { className: "ledger-line-field" },
        h("svg", { viewBox: `0 0 ${view.width} ${view.height}`, preserveAspectRatio: "none", focusable: false },
          series.ticks.map((tick, index) => h("line", {
            key: tick.minor, className: "ledger-line-grid", x1: 0, x2: view.width,
            y1: round(view.height - index * view.height / (series.ticks.length - 1)), y2: round(view.height - index * view.height / (series.ticks.length - 1)),
          })),
          areas.map(area => h("path", { key: area, className: "ledger-line-area", d: area })),
          lines.map(line => h("path", { key: line, className: "ledger-line-path", d: line })),
          second?.lines.map(line => h("path", { key: `compare:${line}`, className: "ledger-line-compare", d: line }))),
        marks.map((mark, index) => h("i", {
          key: index, className: "ledger-line-mark", "data-first": index === 0 || undefined,
          style: { left: percent(mark.x, view.width), top: percent(mark.y, view.height) },
        })),
        second?.marks.map((mark, index) => h("i", {
          key: `compare:${index}`, className: "ledger-line-mark ledger-line-mark-compare",
          style: { left: percent(mark.x, view.width), top: percent(mark.y, view.height) },
        }))),
      h("div", { className: "ledger-line-labels" }, series.points.map((point, index) => h("span", { key: index }, point.label))),
      compare && h("div", { className: "ledger-line-legend" },
        h("span", { "data-line": "main" }, mainName), h("span", { "data-line": "compare" }, compare.label))),
    h("table", { className: "ledger-line-table" },
      h("caption", null, label),
      compare && h("thead", null, h("tr", null, ["Период", mainName, compare.label].map(title => h("th", { key: title, scope: "col" }, title)))),
      h("tbody", null, series.points.map((point, index) => h("tr", { key: index },
        h("th", { scope: "row" }, point.label),
        h("td", null, point.minor === null ? noData : format(point.minor)),
        compare && h("td", null, compare.points[index]?.minor == null ? noData : format(compare.points[index].minor!)))))));
}
