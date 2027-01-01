import { expect, it, vi } from "vitest";
import { createSchemeLayout } from "./scheme-layout.ts";
import { SCHEME_BOX } from "../../core/ports/scheme-layout.ts";

it("маршруты ортогональны, обходят другие блоки, повтор имеет те же координаты", async () => {
  const layout = createSchemeLayout();
  const input = {
    nodes: ["api", "core", "web", "jobs"].map(id => ({ id })),
    links: [
      { a: "api", b: "core", count: 90, back: 2 },
      { a: "api", b: "web", count: 2, back: 0 },
      { a: "web", b: "core", count: 1, back: 0 },
      { a: "web", b: "jobs", count: 8, back: 0 },
    ],
  };
  const output = await layout.place(input);
  expect(output.nodes).toHaveLength(4);
  expect(output.lines).toHaveLength(4);
  expect(output.lines[0]).toMatchObject({ a: "api", b: "core", count: 90, back: 2 });
  for (const { a, b, points } of output.lines) {
    expect(points.length).toBeGreaterThanOrEqual(2);
    for (const [i, end] of points.slice(1).entries()) {
      const start = points[i]!;
      expect(start.x === end.x || start.y === end.y).toBe(true);
      for (const node of output.nodes.filter(node => node.id !== a && node.id !== b)) {
        const overlap = Math.min(start.x, end.x) < node.x + SCHEME_BOX.width && Math.max(start.x, end.x) > node.x
          && Math.min(start.y, end.y) < node.y + SCHEME_BOX.height && Math.max(start.y, end.y) > node.y;
        expect(overlap).toBe(false);
      }
    }
  }
  expect(await layout.place(structuredClone(input))).toBe(output);
  expect(await createSchemeLayout().place(input)).toEqual(output);
});

it("прерывает зависший расчёт, сервер продолжает обслуживать таймеры", async () => {
  const layout = createSchemeLayout({ timeoutMs: 35, start: () => {
    const stop = vi.fn();
    stopped = stop;
    return { result: new Promise(() => {}), stop };
  } });
  let stopped: ReturnType<typeof vi.fn> | undefined;
  const input = { nodes: [{ id: "n" }], links: [] };
  const started = performance.now();
  await expect(layout.place(input)).rejects.toThrow("scheme_layout_timeout");
  expect(stopped).toHaveBeenCalledOnce();
  expect(performance.now() - started).toBeLessThan(800);
});

it("60 частей и 400 связей дают геометрию или освобождают рабочий поток по сроку", async () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: String(i) }));
  const links = Array.from({ length: 400 }, (_, i) => ({
    a: String(Math.floor(i / 10)), b: String(Math.floor(i / 10) + 1 + i % 10), count: 1, back: 0,
  }));
  const start = performance.now();
  const result = await createSchemeLayout().place({ nodes, links }).catch(error => error.message);
  if (typeof result === "string") expect(result).toBe("scheme_layout_timeout");
  else expect(result.lines).toHaveLength(400);
  expect(performance.now() - start).toBeLessThan(2600);
});

it("отмена последнего ждущего освобождает место, остановка закрывает оставшиеся потоки", async () => {
  const stops: Array<ReturnType<typeof vi.fn>> = [];
  const layout = createSchemeLayout({ timeoutMs: 2000, start: () => {
    const stop = vi.fn();
    stops.push(stop);
    return { result: new Promise(() => {}), stop };
  } });
  const a = new AbortController();
  const shared = new AbortController();
  const one = layout.place({ nodes: [{ id: "a" }], links: [] }, a.signal).catch(error => error.message);
  const two = layout.place({ nodes: [{ id: "b" }], links: [] }).catch(error => error.message);
  const other = layout.place({ nodes: [{ id: "a" }], links: [] }, shared.signal).catch(error => error.message);
  a.abort();
  expect(await one).toBe("scheme_layout_aborted");
  expect(stops[0]).not.toHaveBeenCalled();
  shared.abort();
  const three = layout.place({ nodes: [{ id: "c" }], links: [] }).catch(error => error.message);
  expect(await other).toBe("scheme_layout_aborted");
  expect(stops[0]).toHaveBeenCalledOnce();
  expect(stops).toHaveLength(3);
  layout.dispose();
  expect(await Promise.all([two, three])).toEqual(["scheme_layout_aborted", "scheme_layout_aborted"]);
  expect(stops.map(stop => stop.mock.calls.length)).toEqual([1, 1, 1]);
  await expect(layout.place({ nodes: [{ id: "d" }], links: [] })).rejects.toThrow("scheme_layout_aborted");
});

it("повтор после тайм-аута использует отказ из кэша", async () => {
  const start = vi.fn(() => ({ result: new Promise<never>(() => {}), stop: vi.fn() }));
  const layout = createSchemeLayout({ timeoutMs: 12, start });
  const input = { nodes: [{ id: "а" }], links: [] };
  await expect(layout.place(input)).rejects.toThrow("scheme_layout_timeout");
  await expect(layout.place(structuredClone(input))).rejects.toThrow("scheme_layout_timeout");
  expect(start).toHaveBeenCalledOnce();
});

it("отказ по сроку забывается, и раскладка пробуется снова", async () => {
  const start = vi.fn(() => ({ result: new Promise<never>(() => {}), stop: vi.fn() }));
  const layout = createSchemeLayout({ timeoutMs: 12, timeoutKeptMs: 0, start });
  const input = { nodes: [{ id: "а" }], links: [] };
  await expect(layout.place(input)).rejects.toThrow("scheme_layout_timeout");
  await expect(layout.place(input)).rejects.toThrow("scheme_layout_timeout");
  expect(start).toHaveBeenCalledTimes(2);
});
