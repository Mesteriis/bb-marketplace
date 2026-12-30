// P6A-05, проверка (4): отметка stale. Ожидания — счётчики строк `tool_grant_stale` и событий `mcp.grant.stale`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markStale, type MarkStaleInput } from "./lifecycle.ts";
import { buildSnapshot, schemaHash } from "./schema-snapshot.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork } from "../storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { expectLinearGrowth } from "../../../tests/support/p7-growth.ts";


const BIND = "01JFZ0000000000000000000A1";
const H_SEARCH = "82f636964d9e6858cc6dc81109eea964ba18314278cb63cf23d726f33a5d1369";
const H_EMPTY = "8ddd78ed6df8fbec53871a20b5ecf712c9f5e9628fb107b4ec94609dae798eb0";

let st: TestStorage;
let seq = 0;
beforeEach(() => {
  st = createTestStorage();
  const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  if (!r.ok) throw new Error("migration fixture failed");
  seq = 0;
});
afterEach(() => st.close());

const uow = () => createUnitOfWork(st.port, () => null);

function addGrant(id: string, name: string, hash: string | null): void {
  st.port.run(
    "INSERT INTO tool_grant (id, profile_revision_id, binding_id, kind, name, schema_hash, mode, expires_at, rev, created_at, updated_at, created_by) VALUES (?, 'rev-01', ?, 'tool', ?, ?, 'auto', NULL, 1, 0, 0, 'owner')",
    [id, BIND, name, hash],
  );
}

/** Снимок привязки из сырых объектов: проверяется тем же разбором, что и в продукте. */
function snap(objects: { name: string; description?: string; annotations?: object }[], complete = true) {
  const r = buildSnapshot({
    binding_id: BIND, complete, trusted: true, observed_at: 100, protocol_version: "2025-06-18",
    objects: objects.map((o) => ({ kind: "tool", inputSchema: { type: "object" }, ...o })),
  });
  if (!r.ok) throw new Error("snapshot fixture invalid");
  return r.value;
}

const input = (snapshot: ReturnType<typeof snap>, over: Partial<MarkStaleInput> = {}): MarkStaleInput => ({
  binding_id: BIND,
  binding_rev: 1,
  snapshot,
  now: 50,
  event_ids: () => `ev${++seq}`,
  base: { originNodeId: "node-1", sourceTs: 50, receivedTs: 50, correlationId: "corr-1", actor: { kind: "system", id: "mcp" } },
  ...over,
});

const count = (sql: string): number => (st.port.get<{ n: number }>(sql)?.n ?? 0);
const staleRows = () => count("SELECT COUNT(*) AS n FROM tool_grant_stale");
const events = () => count("SELECT COUNT(*) AS n FROM event WHERE action = 'mcp.grant.stale'");

/** Два права на разные объекты: search (хэш из карточки) и find (хэш из закрепления). */
function twoGrants(): void {
  const findHash = (schemaHash({ kind: "tool", name: "find", inputSchema: { type: "object" }, description: "Find text" }) as { ok: true; value: string }).value;
  addGrant("g-search", "search", H_SEARCH);
  addGrant("g-find", "find", findHash);
}

describe("mcp: отметка stale (lifecycle.ts, миграция 0321)", () => {
  it("смена только описания у двух прав: +2 строки reason=changed, +2 события", () => {
    twoGrants();
    const r = markStale(uow(), input(snap([{ name: "search", description: "" }, { name: "find", description: "Find text!" }])));
    expect(r.ok).toBe(true);
    expect(staleRows()).toBe(2);
    expect(events()).toBe(2);
    const row = st.port.get<{ reason: string; observed_hash: string }>("SELECT reason, observed_hash FROM tool_grant_stale WHERE grant_id = 'g-search'");
    expect(row).toEqual({ reason: "changed", observed_hash: H_EMPTY });
  });

  it("повтор с тем же снимком: +0 и +0", () => {
    twoGrants();
    const s = snap([{ name: "search", description: "" }, { name: "find", description: "Find text!" }]);
    expect(markStale(uow(), input(s))).toEqual({ ok: true, value: 2 });
    expect(markStale(uow(), input(s))).toEqual({ ok: true, value: 0 });
    expect(staleRows()).toBe(2);
    expect(events()).toBe(2);
  });

  it("третий хэш: +0; возврат прежнего хэша: +0, права остаются stale", () => {
    twoGrants();
    markStale(uow(), input(snap([{ name: "search", description: "" }, { name: "find", description: "Find text!" }])));
    expect(markStale(uow(), input(snap([{ name: "search", description: "третий" }, { name: "find", description: "третий" }])))).toEqual({ ok: true, value: 0 });
    expect(markStale(uow(), input(snap([{ name: "search", description: "Find text" }, { name: "find", description: "Find text" }])))).toEqual({ ok: true, value: 0 });
    expect(staleRows()).toBe(2);
    expect(events()).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM tool_grant_stale WHERE grant_id = 'g-search' AND observed_hash = '" + H_EMPTY + "'")).toBe(1);
  });

  it("объект исчез из полного снимка: reason=removed, observed_hash NULL", () => {
    addGrant("g-gone", "gone", H_SEARCH);
    markStale(uow(), input(snap([])));
    const row = st.port.get<{ reason: string; observed_hash: string | null }>("SELECT reason, observed_hash FROM tool_grant_stale WHERE grant_id = 'g-gone'");
    expect(row).toEqual({ reason: "removed", observed_hash: null });
    expect(events()).toBe(1);
  });

  it("неполный или недостоверный снимок ничего не меняет: +0 и +0", () => {
    twoGrants();
    markStale(uow(), input(snap([{ name: "search", description: "" }], false)));
    expect(staleRows()).toBe(0);
    expect(events()).toBe(0);
  });

  it("новый объект поставщика прав не создаёт: права +0", () => {
    twoGrants();
    const before = count("SELECT COUNT(*) AS n FROM tool_grant");
    markStale(uow(), input(snap([{ name: "search", description: "Find text" }, { name: "find", description: "Find text" }, { name: "new-tool" }])));
    expect(count("SELECT COUNT(*) AS n FROM tool_grant")).toBe(before);
    expect(staleRows()).toBe(0);
  });

  it("смена только annotations: хэш прежний, +0 и +0", () => {
    addGrant("g-search", "search", H_SEARCH);
    markStale(uow(), input(snap([{ name: "search", description: "Find text", annotations: { readOnlyHint: false } }])));
    expect(staleRows()).toBe(0);
    expect(events()).toBe(0);
  });

  it("событие несёт право и привязку в ссылках (entity_refs)", () => {
    addGrant("g-search", "search", H_SEARCH);
    markStale(uow(), input(snap([{ name: "search", description: "" }])));
    const raw = st.port.get<{ entity_refs_json?: string; entity_refs?: string }>("SELECT * FROM event WHERE action = 'mcp.grant.stale'");
    expect(raw).toBeDefined();
    const text = JSON.stringify(raw);
    expect(text).toContain("g-search");
    expect(text).toContain(BIND);
  });
});

describe("mcp: рост времени отметки по числу прав (README §2.5б)", () => {
  it("отметка растёт линейно по числу прав привязки", () => {
    expectLinearGrowth((size) => {
      const n = Math.max(1, Math.ceil(size / 1024));
      for (let i = 0; i < n; i += 1) addGrant(`g${size}-${i}`, `t${i}`, H_SEARCH);
      const s = snap(Array.from({ length: n }, (_, i) => ({ name: `t${i}`, description: "другое" })));
      return () => {
        st.port.run("DELETE FROM tool_grant_stale");
        markStale(uow(), input(s));
      };
    });
  });
});

// T1336-r1: чужой снимок и отметки только своей привязки.
describe("T1336-r1: отметка — чужой снимок и чужая привязка", () => {
  it("снимок другой привязки — ни одной отметки и события", () => {
    addGrant("g-search", "search", H_SEARCH);
    const other = buildSnapshot({ binding_id: "01JFZ0000000000000000000A2", complete: true, trusted: true, observed_at: 1, protocol_version: "v", objects: [] });
    if (!other.ok) throw new Error("fixture");
    expect(markStale(uow(), input(other.value))).toEqual({ ok: true, value: 0 });
    expect(staleRows()).toBe(0);
    expect(events()).toBe(0);
  });
  it("право другой привязки не отмечается, даже если его объекта нет в снимке", () => {
    st.port.run("INSERT INTO tool_grant (id, profile_revision_id, binding_id, kind, name, schema_hash, mode, expires_at, rev, created_at, updated_at, created_by) VALUES ('g-foreign', 'rev-01', '01JFZ0000000000000000000A2', 'tool', 'gone', ?, 'auto', NULL, 1, 0, 0, 'owner')", [H_SEARCH]);
    markStale(uow(), input(snap([{ name: "search", description: "Find text" }])));
    expect(count("SELECT COUNT(*) AS n FROM tool_grant_stale WHERE grant_id = 'g-foreign'")).toBe(0);
  });
});
