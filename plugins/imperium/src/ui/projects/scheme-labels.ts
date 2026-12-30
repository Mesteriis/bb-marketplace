import { SCHEME_BOX, type PlacedScheme, type SchemePoint } from "../../core/domain/scheme-geometry.ts";

type Line = PlacedScheme["lines"][number];
interface Rect { left: number; top: number; right: number; bottom: number }
interface Segment { from: SchemePoint; to: SchemePoint; vertical: boolean; length: number }
interface Label extends SchemePoint { readonly line: Line; readonly text: string; readonly width: number }

const segments = (line: Line): Segment[] => line.points.slice(1).map((to, i) => {
  const from = line.points[i]!;
  return { from, to, vertical: from.x === to.x, length: Math.abs(from.x - to.x) + Math.abs(from.y - to.y) };
});
const bounds = (from: SchemePoint, to: SchemePoint, pad: number): Rect => ({
  left: Math.min(from.x, to.x) - pad, right: Math.max(from.x, to.x) + pad,
  top: Math.min(from.y, to.y) - pad, bottom: Math.max(from.y, to.y) + pad,
});
const touches = (a: Rect, b: Rect): boolean =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;

const HEIGHT = 16;
function labelBounds({ x, y, width }: Label): Rect {
  return bounds({ x: x - width / 2, y: y - HEIGHT / 2 }, { x: x + width / 2, y: y + HEIGHT / 2 }, 0);
}

function target(segment: Segment, fraction: number, halfSize: number): SchemePoint | undefined {
  const at = segment.length * fraction;
  const clearance = halfSize + 12;
  if (at < clearance || segment.length - at < clearance) return undefined;
  const { from, to } = segment;
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
}

const countText = ({ count, back }: Line) => back ? `${count} / ${back}` : String(count);
const countWidth = (text: string) => text.length * 7 + 8;

/** Место под метки крайних рёбер резервируется сразу, поэтому фокус не двигает схему. */
export function schemeViewport({ width, height, lines }: PlacedScheme) {
  let left = -2;
  let right = width + 2;
  let top = -2;
  let bottom = height + 2;
  for (const line of lines) {
    const half = countWidth(countText(line)) / 2 + 2;
    for (const run of segments(line)) {
      if (run.vertical) {
        left = Math.min(left, run.from.x - half);
        right = Math.max(right, run.from.x + half);
      } else {
        top = Math.min(top, run.from.y - HEIGHT / 2 - 2);
        bottom = Math.max(bottom, run.from.y + HEIGHT / 2 + 2);
      }
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function findLabel(line: Line, runs: readonly Segment[], blocked: readonly Rect[]): Label | undefined {
  const text = countText(line);
  const width = countWidth(text);
  const candidates = [...runs].sort((a, b) => b.length - a.length);
  for (const segment of candidates) {
    const otherRuns = runs.filter(run => run !== segment).map(run => bounds(run.from, run.to, 4));
    for (const offset of [0.5, 0.375, 0.625, 0.25, 0.75, 0.125, 0.875]) {
      const point = target(segment, offset, (segment.vertical ? HEIGHT : width) / 2);
      if (point === undefined) continue;
      const label = { line, text, width, ...point };
      const box = labelBounds(label);
      if (!blocked.some(other => touches(other, box)) && !otherRuns.some(other => touches(other, box))) return label;
    }
  }
  return undefined;
}

export function placeSchemeLabels(lines: readonly Line[], labeled: readonly Line[], nodes: PlacedScheme["nodes"]): readonly Label[] {
  const boxes = nodes.map(node => bounds(node, { x: node.x + SCHEME_BOX.width, y: node.y + SCHEME_BOX.height }, 3));
  const obstacles = lines.map(line => ({
    line, runs: segments(line),
    arrows: [...line.points.slice(-1), ...line.points.slice(0, line.back ? 1 : 0)].map(pt => bounds(pt, pt, 11)),
  }));
  const labels: Label[] = [];
  for (const current of obstacles.filter(({ line }) => labeled.includes(line))) {
    const otherLines = obstacles.filter(other => other !== current)
      .flatMap(({ runs }) => runs.map(run => bounds(run.from, run.to, 4)));
    const label = findLabel(current.line, current.runs, [...boxes, ...otherLines, ...obstacles.flatMap(({ arrows }) => arrows)]);
    if (label === undefined) continue;
    labels.push(label);
    boxes.push(labelBounds(label));
  }
  return labels;
}
