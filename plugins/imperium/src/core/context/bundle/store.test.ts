// P7-01b: хранение пакетов контекста. Ожидания — литералы из карточки (сквозной литерал, таблицы исходов).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { CONTEXT_BUNDLE_STORE_MIGRATION } from "../../storage/migrations/0402-context-bundle-store.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { buildBundle, type Bundle, type BundleItem, type BuildRequest } from "./build.ts";
import { CATEGORIES, ITEM_KINDS, type ItemInput } from "./items.ts";
import { computeManifestHash } from "./manifest-hash.ts";
import type { ContractChange } from "./stale.ts";
import { readBundle, staleBundles, writeBundle, type EventStamp, type StoredBundle } from "./store.ts";

// До регистрации миграция дописывается в конец; после регистрации порядок выпуска берётся из индекса как есть.
const DEFS = MIGRATION_DEFS.includes(CONTEXT_BUNDLE_STORE_MIGRATION) ? MIGRATION_DEFS : [...MIGRATION_DEFS, CONTEXT_BUNDLE_STORE_MIGRATION];

const BASE = { category: "task", scope: "p1", author: "u1", access: "project" } as const;
const A: ItemInput = { ...BASE, id: "a", kind: "brief", sourceUri: "imperium://brief/a", version: "1", sizeBytes: 100 };
const B: ItemInput = { ...BASE, id: "b", kind: "file", sourceUri: "src/x.ts", commit: "a".repeat(40), sizeBytes: 121 };
const C: ItemInput = { ...BASE, id: "c", kind: "summary", sourceUri: "imperium://summary/c", version: "1", summarizes: "a", sizeBytes: 20 };
const REQUEST: BuildRequest = { projectId: "p1", taskId: "t1", contractRevId: "cr1", inlineLimitBytes: 120, items: [A, B, C] };
const CHANGE: ContractChange = { contractId: "c", replacedRevIds: ["cr1"], toRevId: "cr2" };
const ACTOR = { kind: "identity", id: "owner" };

let st: TestStorage;
let uow: UnitOfWork;
let newId: () => string;
let newEventId: () => string;

const counter = (prefix: string) => {
  let n = 0;
  return () => `${prefix}-${++n}`;
};
const stamp = (over: Partial<EventStamp> = {}): EventStamp => ({
  actor: ACTOR, originNodeId: "node-a", sourceTs: 1000, receivedTs: 2000, correlationId: "corr-1", newEventId, ...over,
});

const seedTask = (id: string, projectId = "p1", rev = 1) =>
  st.port.run(
    "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'camp', ?, 'task', 'inbox', 'runnable', ?, 1, 1, 'seed')",
    [id, projectId, rev],
  );
const seedAssignment = (id: string, taskId: string) =>
  st.port.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'pr', 'node-a', '{}', 'offered', 1, 1, 'seed')",
    [id, taskId],
  );

beforeEach(() => {
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: DEFS, now: () => 0 });
  uow = createUnitOfWork(st.port, () => null);
  newId = counter("id");
  newEventId = counter("ev");
  seedTask("t1");
});
afterEach(() => st.close());

const build = (over: Partial<BuildRequest> = {}): Bundle => {
  const result = buildBundle({ ...REQUEST, ...over });
  if (!result.ok) throw new Error(`сборка отклонена: ${result.error.code}`);
  return result.value;
};

/** Пакет с произвольным составом: хэш и размер посчитаны по этим пунктам (сборка такой состав не отдаёт). */
const handmade = (items: BundleItem[], over: Partial<Bundle> = {}): Bundle => ({
  ...build(),
  items,
  manifestHash: computeManifestHash(items),
  inlineBytes: items.filter((i) => i.included === "inline").reduce((n, i) => n + i.sizeBytes, 0),
  ...over,
});

const writeRun = (bundle: Bundle, assignmentId: string | null = null, event = stamp()) =>
  uow.run((tx) => writeBundle(tx, { bundle, assignmentId }, { newId, event }));
/** Код отказа единицы работы: SQL и конфликт ревизии идут её штатным путём. */
const unitCode = (result: ReturnType<UnitOfWork["run"]>) => (result.ok ? "ok" : result.error.code);
const write = (bundle: Bundle, assignmentId: string | null = null) => {
  const result = writeRun(bundle, assignmentId);
  if (!result.ok) throw new Error(`единица работы отклонена: ${result.error.code}`);
  return result.value;
};
const written = (bundle: Bundle, assignmentId: string | null = null): StoredBundle => {
  const result = write(bundle, assignmentId);
  if (!result.ok) throw new Error(`запись отклонена: ${result.error}`);
  return result.value;
};
const read = (id: string) => uow.read((reader) => readBundle(reader, id));
const stored = (id: string): StoredBundle => {
  const result = read(id);
  if (!result.ok) throw new Error(`чтение отклонено: ${result.error}`);
  return result.value;
};
const staleRun = (wrappers: readonly StoredBundle[], change = CHANGE) =>
  uow.run((tx) => staleBundles(tx, { wrappers, change }, stamp({ sourceTs: 2500, receivedTs: 3000, correlationId: "corr-2" })));
const stale = (wrappers: readonly StoredBundle[]) => {
  const result = staleRun(wrappers);
  if (!result.ok || !result.value.ok) throw new Error("устаревание отклонено");
  return result.value.value;
};

const tables = () => ({
  bundles: st.port.all<Record<string, unknown>>("SELECT * FROM context_bundle ORDER BY id"),
  entries: st.port.all<Record<string, unknown>>("SELECT * FROM context_bundle_entry ORDER BY id"),
  events: st.port.all<Record<string, unknown>>("SELECT * FROM event ORDER BY seq"),
});
const counts = () => {
  const t = tables();
  return [t.bundles.length, t.entries.length, t.events.length];
};
const revStates = () => st.port.all<{ id: string; rev: number; state: string }>("SELECT id, rev, state FROM context_bundle ORDER BY id").map((r) => [r.id, r.rev, r.state]);
const events = () =>
  tables().events.map((e) => ({
    id: e.id, action: e.action, refs: JSON.parse(e.entity_refs_json as string) as unknown, actor: JSON.parse(e.actor_json as string) as unknown,
    origin: e.origin_node_id, correlation: e.correlation_id, confidence: e.confidence, result: e.result, sourceTs: e.source_ts, receivedTs: e.received_ts,
  }));

describe("P7-01b: запись и чтение (сквозной литерал)", () => {
  it("сборка литерала: a — inline, b — by_ref, c — inline, inline 120 байт", () => {
    const bundle = build();
    expect(bundle.items.map((i) => [i.id, i.included])).toEqual([["a", "inline"], ["b", "by_ref"], ["c", "inline"]]);
    expect(bundle.inlineBytes).toBe(120);
  });

  it("запись отдаёт обёртку с id-1 и rev 1; шапка и три строки пунктов — по соответствию полей", () => {
    const bundle = build();
    expect(write(bundle)).toEqual({ ok: true, value: { id: "id-1", rev: 1, assignmentId: null, bundle } });
    const audit = { created_at: 2000, updated_at: 2000, created_by: "owner" };
    expect(tables().bundles).toEqual([
      { id: "id-1", task_id: "t1", assignment_id: null, contract_rev_id: "cr1", manifest_hash: bundle.manifestHash, size_bytes: 120, state: "current", rev: 1, ...audit },
    ]);
    const row = { bundle_id: "id-1", category: "task", scope: "p1", author: "u1", access: "project", revision: null, knowledge_status: null, hash: null, ...audit };
    expect(tables().entries).toEqual([
      { ...row, id: "id-2", source_id: "a", kind: "brief", source_uri: "imperium://brief/a", version: "1", commit: null, size_bytes: 100, summarizes: null, included: "inline" },
      { ...row, id: "id-3", source_id: "b", kind: "file", source_uri: "src/x.ts", version: null, commit: "a".repeat(40), size_bytes: 121, summarizes: null, included: "by_ref" },
      { ...row, id: "id-4", source_id: "c", kind: "summary", source_uri: "imperium://summary/c", version: "1", commit: null, size_bytes: 20, summarizes: "a", included: "inline" },
    ]);
  });

  it("чтение id-1: та же обёртка, проект из задачи, excluded пуст, пункты a, b, c, хэш совпадает, событий 0", () => {
    const bundle = build();
    written(bundle);
    const before = counts();
    const result = read("id-1");
    expect(result).toEqual({ ok: true, value: { id: "id-1", rev: 1, assignmentId: null, bundle } });
    const back = stored("id-1").bundle;
    expect([back.projectId, back.taskId, back.contractRevId, back.state, back.manifestHash, back.inlineBytes, back.excluded]).toEqual(
      ["p1", "t1", "cr1", "current", bundle.manifestHash, 120, []],
    );
    expect(back.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(computeManifestHash(back.items)).toBe(tables().bundles[0]!.manifest_hash);
    expect(counts()).toEqual(before);
  });

  it("все поля пункта читаются обратно; excluded сборки не хранится", () => {
    const bundle = build({
      inlineLimitBytes: 10_000,
      items: [
        { ...BASE, id: "art", kind: "artifact", sourceUri: "imperium://artifact/1", revision: 3, hash: "f".repeat(64), sizeBytes: 5 },
        { ...BASE, id: "know", kind: "doc", category: "knowledge", scope: "shared", knowledgeStatus: "verified", sourceUri: "k://1", version: "01J0000000000000000000000A", sizeBytes: 6 },
        { ...BASE, id: "old", kind: "doc", category: "knowledge", knowledgeStatus: "stale", sourceUri: "k://2", version: "1", sizeBytes: 7 },
        { ...BASE, id: "rule", kind: "file", category: "rules", access: "owner", author: "u2", sourceUri: "AGENTS.md", commit: "b".repeat(64), version: "v2.1", sizeBytes: 0 },
      ],
    });
    expect(bundle.excluded).toEqual([{ id: "old", reason: "stale_knowledge" }]);
    written(bundle);
    const back = stored("id-1").bundle;
    expect(back.items).toEqual(bundle.items);
    expect(back.items.map((i) => Object.keys(i).sort())).toEqual(bundle.items.map((i) => Object.keys(i).sort()));
    expect(back.excluded).toEqual([]);
  });

  it("назначение той же задачи записывается и читается", () => {
    seedAssignment("as2", "t1");
    expect(written(build(), "as2").assignmentId).toBe("as2");
    expect(tables().bundles[0]!.assignment_id).toBe("as2");
    expect(stored("id-1").assignmentId).toBe("as2");
  });

  it("состояние пакета сохраняется как есть", () => {
    written({ ...build(), state: "stale" });
    expect(stored("id-1").bundle.state).toBe("stale");
  });
});

describe("P7-01b: атомарность", () => {
  it("два пункта с id 'a' → constraint_violation единицы работы; строк и событий +0", () => {
    const item: BundleItem = { ...A, included: "inline" };
    expect(unitCode(writeRun(handmade([item, item])))).toBe("constraint_violation");
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("отказ записи события откатывает пакет и пункты", () => {
    expect(unitCode(writeRun(build(), null, stamp({ correlationId: "" })))).toBe("invalid_argument");
    expect(counts()).toEqual([0, 0, 0]);
  });
});

describe("P7-01b: событие на запись", () => {
  const CREATED = {
    action: "context_bundle.created", actor: ACTOR, origin: "node-a", correlation: "corr-1", confidence: "observed", result: "ok", sourceTs: 1000, receivedTs: 2000,
  };

  it("запись пакета: одно событие; ссылки на t1 и id-1 с rev 1", () => {
    written(build());
    expect(events()).toEqual([{ ...CREATED, id: "ev-1", refs: [{ type: "task", id: "t1", rev: 1 }, { type: "context_bundle", id: "id-1", rev: 1 }] }]);
  });

  it("rev задачи в ссылке — прочитанная из базы", () => {
    st.port.run("UPDATE task SET rev = 4 WHERE id = 't1'");
    written(build());
    expect(events()[0]!.refs).toEqual([{ type: "task", id: "t1", rev: 4 }, { type: "context_bundle", id: "id-1", rev: 1 }]);
  });

  it("переход: одно событие context_bundle.stale с новой rev пакета; обновляется updated_at", () => {
    st.port.run("UPDATE task SET rev = 4 WHERE id = 't1'");
    const one = written(build());
    stale([one]);
    expect(events().slice(1)).toEqual([{
      id: "ev-2", action: "context_bundle.stale", actor: ACTOR, origin: "node-a", correlation: "corr-2", confidence: "observed", result: "ok",
      sourceTs: 2500, receivedTs: 3000, refs: [{ type: "task", id: "t1", rev: 4 }, { type: "context_bundle", id: "id-1", rev: 2 }],
    }]);
    expect([tables().bundles[0]!.created_at, tables().bundles[0]!.updated_at]).toEqual([2000, 3000]);
  });

  it("три пакета, затронут один → +1; повтор → +0", () => {
    const one = written(build());
    const two = written(build({ contractRevId: "cr8" }));
    const three = written(build({ contractRevId: "cr9" }));
    const first = stale([one, two, three]);
    expect(counts()[2]).toBe(4);
    stale(first.wrappers);
    expect(counts()[2]).toBe(4);
  });
});

describe("P7-01b: устаревание", () => {
  let b1: StoredBundle;
  let b2: StoredBundle;
  beforeEach(() => {
    b1 = written(build());
    b2 = written(build());
  });

  const conflict = (wrappers: readonly StoredBundle[]) => {
    const before = tables();
    expect(unitCode(staleRun(wrappers))).toBe("conflict");
    expect(tables()).toEqual(before);
  };
  /** Ничего не записано: таблицы и события прежние. */
  const unchanged = (wrappers: readonly StoredBundle[], staleTaskIds: string[]) => {
    const before = tables();
    const result = stale(wrappers);
    expect(result).toEqual({ wrappers, staleTaskIds });
    expect(tables()).toEqual(before);
  };

  it("выбрана только b2: b1 — rev 1 current, b2 — rev 2 stale, событий +1", () => {
    const result = stale([b2]);
    expect(result).toEqual({ wrappers: [{ ...b2, rev: 2, bundle: { ...b2.bundle, state: "stale" } }], staleTaskIds: ["t1"] });
    expect(revStates()).toEqual([["id-1", 1, "current"], ["id-5", 2, "stale"]]);
    expect(counts()[2]).toBe(3);
  });

  it("выбраны обе: ревизии 2 и 2, событий +2; пункты не меняются", () => {
    const entries = tables().entries;
    expect(stale([b1, b2]).wrappers.map((w) => [w.id, w.rev, w.bundle.state])).toEqual([["id-1", 2, "stale"], ["id-5", 2, "stale"]]);
    expect(revStates()).toEqual([["id-1", 2, "stale"], ["id-5", 2, "stale"]]);
    expect(counts()[2]).toBe(4);
    expect(tables().entries).toEqual(entries);
  });

  it("повтор с обёртками, прочитанными после перехода: записей и событий 0", () => {
    stale([b1, b2]);
    unchanged([stored("id-1"), stored("id-5")], ["t1"]);
  });

  it("обёртка с чужой rev = 7 → conflict всей операции, в любом порядке", () => {
    conflict([b2, { ...b1, rev: 7 }]);
    conflict([{ ...b1, rev: 7 }, b2]);
    expect(revStates()).toEqual([["id-1", 1, "current"], ["id-5", 1, "current"]]);
  });

  it("строки пакета нет → conflict всей операции", () => {
    st.port.run("DELETE FROM context_bundle WHERE id = 'id-1'");
    conflict([b2, b1]);
  });

  it("пустой список: успех без записей", () => {
    unchanged([], []);
  });

  it("на входе stale: пропуск даже при чужой rev", () => {
    unchanged([{ ...b1, rev: 7, bundle: { ...b1.bundle, state: "stale" } }], ["t1"]);
  });

  it("на входе current и не затронут: пропуск даже при чужой rev", () => {
    unchanged([{ ...b1, rev: 7, bundle: { ...b1.bundle, contractRevId: "cr9" } }], []);
  });

  it("пакет с cr9 в том же вызове пропущен, rev 1", () => {
    const other = written(build({ contractRevId: "cr9" }));
    const result = stale([other, b2]);
    expect(result.wrappers.map((w) => [w.id, w.rev, w.bundle.state])).toEqual([["id-9", 1, "current"], ["id-5", 2, "stale"]]);
    expect(revStates()).toEqual([["id-1", 1, "current"], ["id-5", 2, "stale"], ["id-9", 1, "current"]]);
  });

  describe("задачи переводимой обёртки нет (решение координатора по P7-01b)", () => {
    let foreign: StoredBundle;
    beforeEach(() => {
      seedTask("t2");
      foreign = written(build({ taskId: "t2" }));
      st.port.run("DELETE FROM task WHERE id = 't2'");
    });

    const refused = (wrappers: readonly StoredBundle[]) => {
      const before = tables();
      expect(staleRun(wrappers)).toEqual({ ok: true, value: { ok: false, error: "task_not_found" } });
      expect(tables()).toEqual(before);
    };

    it("одна из N задач отсутствует — 0 записей и 0 событий по всему вызову", () => {
      refused([b1, b2, foreign]);
      refused([foreign, b1]);
    });

    it("проверка задач идёт до первой записи, то есть раньше конфликта ревизии", () => {
      refused([{ ...b1, rev: 7 }, foreign]);
    });

    it("отсутствие задачи непереводимой обёртки вызов не отменяет", () => {
      const skipped = { ...foreign, bundle: { ...foreign.bundle, state: "stale" as const } };
      expect(stale([skipped, b1]).wrappers.map((w) => w.rev)).toEqual([1, 2]);
    });
  });
});

describe("P7-01b: отказы записи", () => {
  const refused = (bundle: Bundle, error: string, assignmentId: string | null = null) => {
    const before = counts();
    expect(write(bundle, assignmentId)).toEqual({ ok: false, error });
    expect(counts()).toEqual(before);
    expect(before).toEqual([0, 0, 0]);
  };
  const zeros = "0".repeat(64);

  it("единственный пункт — stale-знание: сборка успешна и пуста, запись — empty_bundle", () => {
    const bundle = build({ items: [{ ...BASE, id: "k", kind: "doc", category: "knowledge", knowledgeStatus: "stale", sourceUri: "k://1", version: "1", sizeBytes: 1 }] });
    expect(bundle.items).toEqual([]);
    refused(bundle, "empty_bundle");
  });

  it("задачи нет → task_not_found", () => refused(build({ taskId: "t9" }), "task_not_found"));

  it("задача в другом проекте → scope_mismatch", () => {
    st.port.run("UPDATE task SET project_id = 'p2' WHERE id = 't1'");
    refused(build(), "scope_mismatch");
  });

  it("назначения нет → scope_mismatch", () => refused(build(), "scope_mismatch", "as9"));

  it("назначение другой задачи → scope_mismatch", () => {
    seedTask("t2");
    seedAssignment("as1", "t2");
    refused(build(), "scope_mismatch", "as1");
  });

  it("manifestHash из 64 нулей → manifest_mismatch", () => refused({ ...build(), manifestHash: zeros }, "manifest_mismatch"));
  it("inlineBytes 121 → manifest_mismatch", () => refused({ ...build(), inlineBytes: 121 }, "manifest_mismatch"));
  it("пустой contractRevId → manifest_mismatch", () => refused({ ...build(), contractRevId: "" }, "manifest_mismatch"));
  it("пустой manifestHash → manifest_mismatch", () => refused({ ...build(), manifestHash: "" }, "manifest_mismatch"));

  it("пункт вне формата при верных хэше и размере → manifest_mismatch", () => {
    refused(handmade([{ ...A, version: "latest", included: "inline" }]), "manifest_mismatch");
  });

  // Одиночный суррогат база заменяет на U+FFFD: записанный пакет уже не прочитался бы, поэтому отказ — при записи.
  it.each([["sourceUri", { sourceUri: "imperium://brief/\uD800" }], ["id", { id: "a\uDC00" }], ["scope", { scope: "p\uD800x" }]])(
    "одиночный суррогат в %s → manifest_mismatch, записей 0", (_field, broken) => {
      refused(handmade([{ ...A, ...broken, included: "inline" }]), "manifest_mismatch");
    });

  it("пункт с лишним полем → manifest_mismatch", () => {
    refused(handmade([{ ...A, included: "inline", transcript: "…" } as BundleItem]), "manifest_mismatch");
  });

  it("первая подходящая строка: пустой пакет раньше отсутствия задачи", () => refused({ ...build({ taskId: "t9" }), items: [] }, "empty_bundle"));
  it("первая подходящая строка: отсутствие задачи раньше назначения", () => refused(build({ taskId: "t9" }), "task_not_found", "as9"));
  it("первая подходящая строка: чужой проект раньше расхождения манифеста", () => {
    st.port.run("UPDATE task SET project_id = 'p2' WHERE id = 't1'");
    refused({ ...build(), manifestHash: zeros }, "scope_mismatch");
  });
  it("первая подходящая строка: назначение раньше расхождения манифеста", () => refused({ ...build(), manifestHash: zeros }, "scope_mismatch", "as9"));
});

describe("P7-01b: отказы чтения", () => {
  let bundle: Bundle;
  beforeEach(() => {
    bundle = build();
    written(bundle);
  });

  const refused = (error: string, id = "id-1") => {
    const before = tables();
    expect(read(id)).toEqual({ ok: false, error });
    expect(tables()).toEqual(before);
  };
  const corrupt = (sql: string) => {
    expect(st.port.run(sql).changes).toBeGreaterThan(0);
    refused("manifest_mismatch");
  };

  it("пакета нет → bundle_not_found", () => refused("bundle_not_found", "нет"));

  it("задача удалена → task_not_found, раньше расхождения манифеста", () => {
    st.port.run("DELETE FROM task WHERE id = 't1'");
    refused("task_not_found");
    st.port.run("DELETE FROM context_bundle_entry");
    refused("task_not_found");
  });

  it("size_bytes строки a 100 → 99", () => corrupt("UPDATE context_bundle_entry SET size_bytes = 99 WHERE source_id = 'a'"));
  it("источник строки by_ref изменён (сумму inline не меняет)", () => corrupt("UPDATE context_bundle_entry SET source_uri = 'src/y.ts' WHERE source_id = 'b'"));
  it("size_bytes шапки 120 → 121", () => corrupt("UPDATE context_bundle SET size_bytes = 121"));
  it("size_bytes шапки NULL", () => corrupt("UPDATE context_bundle SET size_bytes = NULL"));
  it("contract_rev_id NULL", () => corrupt("UPDATE context_bundle SET contract_rev_id = NULL"));
  it("contract_rev_id пустой", () => corrupt("UPDATE context_bundle SET contract_rev_id = ''"));
  it("manifest_hash NULL", () => corrupt("UPDATE context_bundle SET manifest_hash = NULL"));
  it("manifest_hash пустой", () => corrupt("UPDATE context_bundle SET manifest_hash = ''"));
  it("строки пунктов удалены", () => corrupt("DELETE FROM context_bundle_entry"));

  it("строк пунктов нет, а шапка согласована с пустым составом", () => {
    st.port.run("DELETE FROM context_bundle_entry");
    st.port.run("UPDATE context_bundle SET size_bytes = 0, manifest_hash = ?", [computeManifestHash([])]);
    refused("manifest_mismatch");
  });

  it("version строки a = 'latest' и пересчитанный хэш шапки: ловит только проверка пункта", () => {
    const changed = bundle.items.map((i) => (i.id === "a" ? { ...i, version: "latest" } : i));
    st.port.run("UPDATE context_bundle_entry SET version = 'latest' WHERE source_id = 'a'");
    st.port.run("UPDATE context_bundle SET manifest_hash = ?", [computeManifestHash(changed)]);
    refused("manifest_mismatch");
  });
});

describe("P7-01b: порядок чтения", () => {
  const item = (id: string, category: ItemInput["category"]): BundleItem => ({ ...A, id, category, sizeBytes: 1, included: "inline" });
  const rawOrder = () => st.port.all<{ source_id: string }>("SELECT * FROM context_bundle_entry WHERE bundle_id = ?", ["id-1"]).map((r) => r.source_id);
  const readOrder = () => stored("id-1").bundle.items.map((i) => i.id);

  it("база отдаёт a раньше z, чтение — z (rules), затем a (task)", () => {
    written(handmade([item("a", "task"), item("z", "rules")]));
    expect(rawOrder()).toEqual(["a", "z"]);
    expect(readOrder()).toEqual(["z", "a"]);
  });

  it("категории идут в порядке rules, knowledge, profile, task", () => {
    const knowledge: BundleItem = { ...item("c", "knowledge"), knowledgeStatus: "proposed" };
    written(handmade([item("a", "task"), item("b", "profile"), knowledge, item("d", "rules")]));
    expect(readOrder()).toEqual(["d", "c", "b", "a"]);
  });

  it("внутри категории — сравнение строк JS, а не порядок строк базы", () => {
    written(handmade([item("\uFFFF", "task"), item("\u{10000}", "task"), item("b", "task"), item("B", "task")]));
    expect(rawOrder()).toEqual(["B", "b", "\uFFFF", "\u{10000}"]);
    expect(readOrder()).toEqual(["B", "b", "\u{10000}", "\uFFFF"]);
  });
});

describe("P7-01b: перечни CHECK миграции равны перечням P7-01", () => {
  const listed = (column: string) => {
    const found = new RegExp(`\\b${column} IN \\(([^)]*)\\)`).exec(CONTEXT_BUNDLE_STORE_MIGRATION.statements[0]!);
    return (found?.[1] ?? "").split(",").map((v) => v.replace(/'/g, "")).sort();
  };

  it("kind — ITEM_KINDS, category — CATEGORIES", () => {
    expect(listed("kind")).toEqual([...ITEM_KINDS].sort());
    expect(listed("category")).toEqual([...CATEGORIES].sort());
  });
});
