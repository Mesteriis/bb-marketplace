// P6A-03, строка 2 и проверка (4): конфликт отклоняет публикацию с описанием обеих сторон.
import { describe, expect, it } from "vitest";
import { assembleSkillSet } from "./binding.ts";
import { HASH_A, HASH_B, binding, record } from "./fixtures.ts";

const run = (selected: Record<string, unknown>[]) =>
  assembleSkillSet({ selected, catalog: [record("a"), record("b", HASH_B)], policy: { excludeUnavailable: true } });
const side = (id: string, name = `навык-${id}`, tree_hash = HASH_A, description = "Порядок отладки") => ({ binding_id: id, name, tree_hash, description });
const conflict = (reason: string, ...sides: unknown[]) => ({ ok: false, code: "skill_conflict", conflict: { reason, sides } });

describe("конфликты набора", () => {
  it("одностороннее conflicts_with в любую сторону", () => {
    const expected = conflict("declared", side("a"), side("b", "навык-b", HASH_B));
    expect(run([binding("b", { tree_hash: HASH_B }), binding("a", { conflicts_with: ["b"] })])).toEqual(expected);
    expect(run([binding("a"), binding("b", { tree_hash: HASH_B, conflicts_with: ["a"] })])).toEqual(expected);
  });

  it("взаимное conflicts_with", () => {
    const r = run([binding("a", { conflicts_with: ["b"] }), binding("b", { tree_hash: HASH_B, conflicts_with: ["a"] })]);
    expect(r).toEqual(conflict("declared", side("a"), side("b", "навык-b", HASH_B)));
  });

  it("(2) одно имя с разными tree_hash", () => {
    const r = run([binding("a", { name: "review" }), binding("b", { name: "review", tree_hash: HASH_B })]);
    expect(r).toEqual(conflict("same_name", side("a", "review"), side("b", "review", HASH_B)));
  });

  it("одно имя с одинаковым tree_hash конфликтом не является", () => {
    const r = assembleSkillSet({ selected: [binding("a", { name: "review" }), binding("b", { name: "review" })], catalog: [record("a"), record("b")] });
    expect(r.ok && r.requested.skills.map((s) => s.binding_id)).toEqual(["a", "b"]);
  });

  it("два противоречивых описания одной привязки", () => {
    const r = run([binding("a"), binding("a", { description: "Другое правило" })]);
    expect(r).toEqual(conflict("same_binding", side("a"), side("a", "навык-a", HASH_A, "Другое правило")));
  });

  it("та же привязка с другим порядком ключей — не конфликт", () => {
    const reordered = Object.fromEntries(Object.entries(binding("a")).reverse());
    const r = run([binding("a"), reordered]);
    expect(r.ok && r.requested.skills).toHaveLength(1);
  });

  it("конфликт несоседних привязок: первая и третья по порядку", () => {
    const catalog = [record("a"), record("b"), record("c", HASH_B)];
    const declared = assembleSkillSet({ selected: [binding("a", { conflicts_with: ["c"] }), binding("b"), binding("c", { tree_hash: HASH_B })], catalog });
    expect(declared).toEqual(conflict("declared", side("a"), side("c", "навык-c", HASH_B)));
    const named = assembleSkillSet({ selected: [binding("a", { name: "review" }), binding("b"), binding("c", { name: "review", tree_hash: HASH_B })], catalog });
    expect(named).toEqual(conflict("same_name", side("a", "review"), side("c", "review", HASH_B)));
  });

  it("conflicts_with на невыбранную привязку не мешает", () => {
    expect(run([binding("a", { conflicts_with: ["z"] })]).ok).toBe(true);
  });

  it("строка 2 сильнее строки 3: конфликт важнее отсутствия в каталоге", () => {
    const r = assembleSkillSet({ selected: [binding("a", { mode: "mandatory", conflicts_with: ["b"] }), binding("b")], catalog: [] });
    expect(!r.ok && r.code).toBe("skill_conflict");
  });
});
