import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../storage/unit-of-work.ts";
import { readCandidate, recordCandidates } from "./candidate.ts";
import { registerComponent, type Write } from "./component.ts";

const BASE = "1".repeat(40);
const C1 = "2".repeat(40);
const C2 = "3".repeat(64);
const write = (id: string): Write => ({ at: 200, actor: { kind: "identity", id: "owner-1" }, journal: { id, originNodeId: "node-1", correlationId: id } });

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  run((tx) => registerComponent(tx, {
    id: "donor-a", sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: BASE,
    license: { spdx: "MIT", fileHash: "a".repeat(64) }, importedPaths: [], variant: "mechanism", localPatchesRef: null,
  }, { ...write("seed"), journal: "command" }));
});
afterEach(() => st.close());

function run<T>(body: (tx: Tx) => T): T {
  const result = createUnitOfWork(st.port, () => null).run(body);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
const rows = (table: string) => st.port.all(`SELECT * FROM ${table} ORDER BY rowid`);
const events = () => st.port.all<{ action: string }>("SELECT action FROM event ORDER BY origin_seq").map((e) => e.action);
const discover = (commits: readonly { commitId: string; summary: string }[], id = "ev-1", componentId = "donor-a") =>
  run((tx) => recordCandidates(tx, { componentId, commits }, write(id)));

describe("P8-05 (2): обнаружение коммита создаёт кандидата и кода не меняет", () => {
  it("новый коммит — одна строка и одно событие; компонент и решения не тронуты", () => {
    const before = rows("upstream_component");
    expect(discover([{ commitId: C1, summary: "fix: queue" }])).toEqual({
      ok: true, value: { added: [{ type: "upstream_candidate", id: `donor-a@${C1}`, rev: 1 }] },
    });
    expect(rows("upstream_candidate")).toEqual([{
      id: `donor-a@${C1}`, component_id: "donor-a", commit_id: C1, summary: "fix: queue", discovered_at: 200,
      created_at: 200, updated_at: 200, created_by: "owner-1",
    }]);
    expect(events()).toEqual(["upstream.candidate.discover"]);
    expect(rows("upstream_component")).toEqual(before);
    expect(rows("upstream_decision")).toEqual([]);
    expect(run((tx) => readCandidate(tx, `donor-a@${C1}`))).toEqual({ id: `donor-a@${C1}`, componentId: "donor-a", commitId: C1 });
  });

  it("повтор — ни строк, ни событий; новый рядом добавляется один", () => {
    discover([{ commitId: C1, summary: "s" }]);
    expect(discover([{ commitId: C1, summary: "другое" }], "ev-2")).toEqual({ ok: true, value: { added: [] } });
    expect(events()).toEqual(["upstream.candidate.discover"]);
    expect(discover([{ commitId: C1, summary: "s" }, { commitId: C2, summary: "t" }], "ev-3")).toMatchObject({ ok: true });
    expect(rows("upstream_candidate")).toHaveLength(2);
    expect(rows("upstream_candidate")).toMatchObject([{ summary: "s" }, { commit_id: C2 }]);
  });

  it("один коммит дважды в снимке — одна строка", () => {
    discover([{ commitId: C1, summary: "s" }, { commitId: C1, summary: "s" }]);
    expect(rows("upstream_candidate")).toHaveLength(1);
  });

  it("внутри команды событие пишет execute", () => {
    run((tx) => recordCandidates(tx, { componentId: "donor-a", commits: [{ commitId: C1, summary: "s" }] }, { ...write("x"), journal: "command" }));
    expect(rows("upstream_candidate")).toHaveLength(1);
    expect(events()).toEqual([]);
  });

  it("неизвестный компонент — отказ без записи", () => {
    expect(discover([{ commitId: C1, summary: "s" }], "ev-1", "donor-z")).toEqual({ ok: false, error: { code: "upstream_component_not_found" } });
    expect(rows("upstream_candidate")).toEqual([]);
    expect(events()).toEqual([]);
  });

  it.each(["HEAD", "2222222", "g".repeat(40), ""])("негодный коммит %j — не пишется ничего, даже соседний", (commitId) => {
    expect(discover([{ commitId: C1, summary: "s" }, { commitId, summary: "s" }])).toEqual({
      ok: false, error: { code: "upstream_invalid", field: "commitId" },
    });
    expect(rows("upstream_candidate")).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("текст донора обрезается до 200 знаков и без управляющих", () => {
    discover([{ commitId: C1, summary: "a\u001b[31m\nb" + "x".repeat(300) }]);
    expect(rows("upstream_candidate")).toMatchObject([{ summary: "a [31m b" + "x".repeat(192) }]);
  });
});
