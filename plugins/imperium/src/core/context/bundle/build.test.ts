import { describe, expect, it } from "vitest";
import { buildBundle, DEFAULT_INLINE_LIMIT_BYTES } from "./build.ts";
import type { ItemInput } from "./items.ts";

const req = (items: ItemInput[], extra: Record<string, unknown> = {}) => ({
  projectId: "p-alpha",
  taskId: "t1",
  contractRevId: "c-rev-1",
  items,
  ...extra,
});

// Пункт с источником и версией (проверка 2). По умолчанию — материал задачи своего проекта.
const item = (id: string, sizeBytes: number, over: Partial<ItemInput> = {}): ItemInput => ({
  id,
  kind: "brief",
  category: "task",
  scope: "p-alpha",
  author: "owner",
  access: "project",
  sizeBytes,
  sourceUri: `brief://${id}`,
  version: "v1",
  ...over,
});

const includedMap = (items: { id: string; included: string }[]) =>
  Object.fromEntries(items.map((i) => [i.id, i.included]));

describe("лимит inline: ПТУ-8 — 16 КиБ, остальное by_ref (проверка 1)", () => {
  it("значение по умолчанию — 16384 байта", () => {
    expect(DEFAULT_INLINE_LIMIT_BYTES).toBe(16384);
  });

  it("пункт ровно 16384 байта включается inline, inlineBytes = 16384", () => {
    const r = buildBundle(req([item("a", 16384)]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(includedMap(r.value.items)).toEqual({ a: "inline" });
      expect(r.value.inlineBytes).toBe(16384);
    }
  });

  it("пункт 16385 байт с версией уходит by_ref, а не отклоняется", () => {
    const r = buildBundle(req([item("a", 16385)]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(includedMap(r.value.items)).toEqual({ a: "by_ref" });
  });

  it("два пункта 16384 + 1: второй уходит by_ref, inlineBytes = 16384", () => {
    const r = buildBundle(req([item("a", 16384), item("b", 1)]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(includedMap(r.value.items)).toEqual({ a: "inline", b: "by_ref" });
      expect(r.value.inlineBytes).toBe(16384);
    }
  });

  it("настраиваемый лимит 100: 60 и 60 — второй by_ref", () => {
    const r = buildBundle(req([item("a", 60), item("b", 60)], { inlineLimitBytes: 100 }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(includedMap(r.value.items)).toEqual({ a: "inline", b: "by_ref" });
  });

  it("лимит 0 или дробный — invalid_input", () => {
    expect(buildBundle(req([item("a", 1)], { inlineLimitBytes: 0 }))).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(buildBundle(req([item("a", 1)], { inlineLimitBytes: 1.5 }))).toMatchObject({ ok: false });
  });
});

describe("порядок входа не влияет на результат (проверка 1, 'порядок входов')", () => {
  it("два пункта по 10000 байт в порядке a,b и b,a дают одинаковые included и manifestHash", () => {
    const a = item("a", 10000);
    const b = item("b", 10000);
    const ab = buildBundle(req([a, b]));
    const ba = buildBundle(req([b, a]));
    expect(ab.ok && ba.ok).toBe(true);
    if (ab.ok && ba.ok) {
      expect(includedMap(ab.value.items)).toEqual({ a: "inline", b: "by_ref" });
      expect(includedMap(ba.value.items)).toEqual({ a: "inline", b: "by_ref" });
      expect(ab.value.manifestHash).toBe(ba.value.manifestHash);
    }
  });

  it("общие правила (rules) размещаются раньше материала задачи (task) при нехватке лимита", () => {
    const task = item("a", 16000, { category: "task" });
    const rules = item("z", 16000, { category: "rules" });
    const r = buildBundle(req([task, rules]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(includedMap(r.value.items)).toEqual({ z: "inline", a: "by_ref" });
  });

  it("внутри категории пункты упорядочены по id, независимо от входа", () => {
    const r = buildBundle(req([item("c", 1), item("a", 1), item("b", 1)]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});

describe("состав пакета: проверки (2), (4), (5) и негативные", () => {
  it("повтор id отклоняется duplicate_id", () => {
    expect(buildBundle(req([item("a", 1), item("a", 2)]))).toEqual({
      ok: false,
      error: { code: "duplicate_id", id: "a" },
    });
  });

  it("отозванное знание: вся сборка отклонена revoked_knowledge (негативная)", () => {
    const r = buildBundle(req([item("k1", 5, { category: "knowledge", knowledgeStatus: "revoked" })]));
    expect(r).toEqual({ ok: false, error: { code: "revoked_knowledge", id: "k1" } });
  });

  it("устаревшее знание не включается и попадает в excluded с причиной stale_knowledge", () => {
    const r = buildBundle(req([item("k2", 5, { category: "knowledge", knowledgeStatus: "stale" })]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items).toEqual([]);
      expect(r.value.excluded).toEqual([{ id: "k2", reason: "stale_knowledge" }]);
    }
  });

  it("материал другого проекта по scope не включается (A27, A47); shared и свой проект включаются", () => {
    const r = buildBundle(
      req([item("x", 5, { scope: "p-beta" }), item("y", 5, { scope: "shared" }), item("z", 5)]),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items.map((i) => i.id)).toEqual(["y", "z"]);
      expect(r.value.excluded).toEqual([{ id: "x", reason: "other_project" }]);
    }
  });

  it("уровни разделены: порядок категорий rules, knowledge, profile, task", () => {
    const r = buildBundle(
      req([
        item("t", 1, { category: "task" }),
        item("p", 1, { category: "profile" }),
        item("k", 1, { category: "knowledge", knowledgeStatus: "verified" }),
        item("r", 1, { category: "rules" }),
      ]),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.items.map((i) => i.category)).toEqual(["rules", "knowledge", "profile", "task"]);
  });

  it("ошибка пункта поднимается в сборку с его id", () => {
    expect(buildBundle(req([item("f", 1, { kind: "file", version: undefined, commit: undefined })]))).toEqual({
      ok: false,
      error: { code: "unversioned_reference", id: "f" },
    });
  });

  it("артефакт ревизии 2 доступен по версии, ревизия сохранена (R11-19)", () => {
    const r = buildBundle(req([item("art", 100, { kind: "artifact", sourceUri: "artifact://a1", version: undefined, revision: 2 })]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.items[0]).toMatchObject({ id: "art", revision: 2, included: "inline" });
  });

  it("пустой список пунктов — invalid_input (пакет без содержимого не собирается)", () => {
    expect(buildBundle(req([]))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it.each(["projectId", "taskId", "contractRevId"])("пустой %s — invalid_input", (field) => {
    expect(buildBundle(req([item("a", 1)], { [field]: "" }))).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });
});

describe("форма результата (R14-01)", () => {
  it("пакет несёт только поля контекста, без переписки", () => {
    const r = buildBundle(req([item("a", 10)]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.value).sort()).toEqual(
        ["contractRevId", "excluded", "inlineBytes", "items", "manifestHash", "projectId", "state", "taskId"].sort(),
      );
      expect(r.value.state).toBe("current");
      expect(r.value.manifestHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.value.taskId).toBe("t1");
      expect(r.value.contractRevId).toBe("c-rev-1");
    }
  });
});
