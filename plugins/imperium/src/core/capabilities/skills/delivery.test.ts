// P6A-03: можно ли доставить привязку. Негативный случай и (c): исчезновение донора не ломает свою копию.
import { describe, expect, it } from "vitest";
import { checkDelivery, UNAVAILABLE_REASONS, type CatalogEntry } from "./delivery.ts";
import { SkillBindingSchema, type SkillBinding } from "./binding.ts";
import { HASH_A, HASH_B, binding, record } from "./fixtures.ts";

const parse = (over: Record<string, unknown> = {}): SkillBinding => SkillBindingSchema.parse(binding("a", over));
const bundled = () => parse({ source: { kind: "imperium_bundled", registration_id: "reg-own", plugin_id: "donor" }, delivery: "native_plugin_root" });
const own = { tree_hash: HASH_A, sources: [{ id: "reg-own", name: "n" }], files: [] };
const donor = { tree_hash: HASH_B, sources: [{ id: "reg-donor", name: "n" }], files: [] };

describe("доставка", () => {
  it("перечень причин недоступности содержимого закрыт: пять", () => {
    expect([...UNAVAILABLE_REASONS]).toEqual(["list_truncated", "too_many_files", "file_truncated", "not_text", "read_failed"]);
  });

  it("(c) поставщик удалён, а своя копия есть → native_plugin_root сохраняется", () => {
    expect(checkDelivery(bundled(), [donor, own])).toEqual({ ok: true, delivery: "native_plugin_root" });
    expect(checkDelivery(bundled(), [own])).toEqual({ ok: true, delivery: "native_plugin_root" });
  });

  it("поставщик есть, а своей копии нет → не доставляется", () => {
    expect(checkDelivery(bundled(), [donor])).toEqual({ ok: false, reason: "not_in_catalog" });
  });

  it("native_plugin_root только у своей копии Империума", () => {
    const external = parse({ delivery: "native_plugin_root" });
    expect(checkDelivery(external, [record("a")])).toEqual({ ok: false, reason: "not_bundled" });
  });

  it("snapshot_inline внешнего навыка: запись есть и совпадает", () => {
    expect(checkDelivery(parse(), [record("a")])).toEqual({ ok: true, delivery: "snapshot_inline" });
  });

  it("без registration_id запись не найти: имя не подменяет идентификатор", () => {
    expect(checkDelivery(parse({ source: { kind: "bb_user" } }), [record("a")])).toEqual({ ok: false, reason: "not_in_catalog" });
  });

  it("две записи одной регистрации: годится только если обе доступны и совпадают", () => {
    const broken = { unavailable: "read_failed", sources: [{ id: "reg-a", name: "n" }] } as CatalogEntry;
    expect(checkDelivery(parse(), [record("a"), broken])).toEqual({ ok: false, reason: "content_unavailable", content: "read_failed" });
    expect(checkDelivery(parse(), [record("a"), record("a", HASH_B)])).toEqual({ ok: false, reason: "tree_hash_mismatch" });
  });

  it("запись с хэшем и признаком недоступности считается недоступной", () => {
    const both = { ...record("a"), unavailable: "not_text" } as unknown as CatalogEntry;
    expect(checkDelivery(parse(), [both])).toEqual({ ok: false, reason: "content_unavailable", content: "not_text" });
  });
});
