import { describe, expect, it } from "vitest";
import { buildBundle } from "./build.ts";
import type { ItemInput } from "./items.ts";

// Проверка (4) карточки P7-01: резюме дополняет первоисточник, но не заменяет его; ссылка — на пункт того же пакета.
const req = (items: ItemInput[]) => ({ projectId: "p-alpha", taskId: "t1", contractRevId: "c-rev-1", items });

const doc = (id: string, over: Partial<ItemInput> = {}): ItemInput => ({
  id,
  kind: "doc",
  category: "task",
  scope: "p-alpha",
  author: "owner",
  access: "project",
  sizeBytes: 100,
  sourceUri: `doc://${id}`,
  version: "v1",
  ...over,
});

const summaryOf = (id: string, summarizes: string | undefined): ItemInput => ({
  ...doc(id),
  kind: "summary",
  sourceUri: `doc://${id}`,
  summarizes,
});

describe("резюме на уровне пакета: проверка (4)", () => {
  it("резюме, указывающее на пункт того же пакета, принимается", () => {
    const r = buildBundle(req([doc("d1"), summaryOf("s1", "d1")]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.items.map((i) => i.id)).toEqual(["d1", "s1"]);
  });

  it("резюме на пункт, которого нет в пакете, отклоняется summary_without_source", () => {
    expect(buildBundle(req([summaryOf("s1", "d9")]))).toEqual({
      ok: false,
      error: { code: "summary_without_source", id: "s1" },
    });
  });

  // P7-01c, литерал (7): первоисточник исключён (чужой проект) — резюме исключается вместе с ним, сборка идёт.
  it("(7) резюме на первоисточник чужого проекта исключается source_excluded; сборка продолжается", () => {
    const r = buildBundle(req([doc("d1", { scope: "p-beta" }), summaryOf("s1", "d1"), doc("d2")]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items.map((i) => i.id)).toEqual(["d2"]);
      expect(r.value.excluded).toEqual([
        { id: "d1", reason: "other_project" },
        { id: "s1", reason: "source_excluded" },
      ]);
    }
  });

  // P7-01c, литерал (6): устаревшее знание — первоисточник; резюме на него исключается, сборка идёт.
  it("(6) резюме на устаревшее знание исключается source_excluded; в пакете только d1", () => {
    const stale = doc("k1", { category: "knowledge", knowledgeStatus: "stale" });
    const r = buildBundle(req([stale, summaryOf("s1", "k1"), doc("d1")]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items.map((i) => i.id)).toEqual(["d1"]);
      expect(r.value.excluded).toEqual([
        { id: "k1", reason: "stale_knowledge" },
        { id: "s1", reason: "source_excluded" },
      ]);
    }
  });

  // P7-01c, литерал (8а): ошибка входа сильнее исключения — резюме на резюме отказывает, даже если первоисточник исключён.
  it("(8а) резюме s2 на резюме s1, чей первоисточник исключён, — отказ summary_of_summary, id s2", () => {
    const stale = doc("k1", { category: "knowledge", knowledgeStatus: "stale" });
    expect(buildBundle(req([stale, summaryOf("s1", "k1"), summaryOf("s2", "s1"), doc("d1")]))).toEqual({
      ok: false,
      error: { code: "summary_of_summary", id: "s2" },
    });
  });

  it("резюме на резюме отклоняется summary_of_summary", () => {
    expect(buildBundle(req([doc("d1"), summaryOf("s1", "d1"), summaryOf("s2", "s1")]))).toEqual({
      ok: false,
      error: { code: "summary_of_summary", id: "s2" },
    });
  });

  it("резюме на себя отклоняется summary_of_summary (цель — резюме)", () => {
    expect(buildBundle(req([summaryOf("s1", "s1")]))).toEqual({
      ok: false,
      error: { code: "summary_of_summary", id: "s1" },
    });
  });
});
