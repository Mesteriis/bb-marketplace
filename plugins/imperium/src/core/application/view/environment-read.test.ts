// P3C-10: чтение режима среды для диагностики — по собственному узлу, причины из последнего события в порядке журнала.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import type { PreflightRecord } from "../assurance/environment/mode.ts";
import { recordHostPreflight, recordHostsUnavailable, type PreflightWriter } from "../assurance/environment/record.ts";
import { readCurrentEnvironment, readEnvironment } from "./environment-read.ts";

let st: TestStorage;
let uow: UnitOfWork;
let now: number;
let seq: number;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  now = 100;
  seq = 0;
});
afterEach(() => st.close());

const writer = (nodeId = "n1", bootId = "b1"): PreflightWriter => ({ uow, nodeId, bootId, clock: { now: () => now }, newId: () => `ev-${++seq}` });
const pre = (hostId: string, reasons: string[]): PreflightRecord => ({
  hostId, env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable",
  unavailable_on_host: false, reasons, facts: {} as never, factsKey: "",
});
const record = (hostId: string, reasons = ["g2_unverified"], nodeId = "n1", bootId = "b1") =>
  expect(
    recordHostPreflight(writer(nodeId, bootId), {
      preflight: pre(hostId, reasons), collected: { unverified: ["os_user_unverified"], permissions: [], unanswered: [] }, hostProbe: "disabled",
    }),
  ).toMatchObject({ ok: true });
/** Чтение в запуске `b1`, в котором пишет `record` по умолчанию. */
const read = (pending = false, nodeId = "n1", bootId = "b1") => readEnvironment(uow, nodeId, bootId, pending);
const current = (bootId: string, hostId: string, nodeId = "n1") => uow.read((reader) => readCurrentEnvironment(reader, nodeId, bootId, hostId));
const view = (hostId: string, reasons = ["g2_unverified"], at = 100, isCurrent = true) => ({
  current: isCurrent,
  hostId, envMode: "P", isolation: "gateway_only", method: "unavailable", evidenceLevel: "none", hostProbe: "disabled", at, reasons,
  unverified: ["os_user_unverified"],
});
const journal = () => st.port.all("SELECT seq FROM event");

describe("чтение режима среды", () => {
  it("пусто: ни строк, ни записи узла; признак pending отдаётся как есть", () => {
    expect(read(true)).toEqual({ pending: true, hosts: [], node: null });
    expect(read()).toEqual({ pending: false, hosts: [], node: null });
  });

  it("по host в порядке hostId; чужой узел не виден", () => {
    record("h2");
    record("h1");
    record("h1", ["same_server"], "n2");
    expect(read()).toEqual({ pending: false, hosts: [view("h1"), view("h2")], node: null });
    expect(read(false, "n2").hosts).toEqual([view("h1", ["same_server", "g2_unverified"])]);
  });

  it("причины — из последнего события в порядке журнала, а не по времени", () => {
    now = 500;
    record("h1", ["probe_unavailable", "g2_unverified"]);
    now = 100;
    record("h1", ["same_server", "g2_unverified"]);
    expect(read().hosts).toEqual([view("h1", ["same_server", "g2_unverified"], 100)]);
  });

  it("(10) строке Г и enforced не верит: П, gateway_only и stored_mode_ignored", () => {
    st.port.run(
      "INSERT INTO host_environment (node_id, host_id, env_mode, isolation, topology_checked, method, evidence_level, at, created_at, updated_at, created_by) VALUES ('n1', 'h1', 'G', 'enforced', 1, 'process', 'probe', 7, 7, 7, 'x')",
    );
    expect(read().hosts).toEqual([
      {
        current: false, hostId: "h1", envMode: "P", isolation: "gateway_only", method: "process", evidenceLevel: "probe", hostProbe: null, at: 7,
        reasons: ["stored_mode_ignored"], unverified: [],
      },
    ]);
  });

  it.each([
    ["env_mode", "G", "gateway_only"],
    ["isolation", "P", "enforced"],
  ])("(10) расхождение только в %s: причины события и stored_mode_ignored", (_column, envMode, isolation) => {
    record("h1");
    st.port.run("UPDATE host_environment SET env_mode = ?, isolation = ?", [envMode, isolation]);
    expect(read().hosts).toEqual([view("h1", ["g2_unverified", "stored_mode_ignored"])]);
  });

  it("(11) запись уровня узла, пока последнее событие узла — без host", () => {
    recordHostsUnavailable(writer(), { reason: "hosts_list_timeout", hostProbe: "disabled" });
    expect(read()).toEqual({
      pending: false, hosts: [], node: { current: true, result: "hosts_unavailable", reasons: ["hosts_list_timeout"], at: 100 },
    });
    record("h1");
    expect(read()).toEqual({ pending: false, hosts: [view("h1")], node: null });
  });

  it("(13) запись прошлого запуска при отказе списка остаётся историей рядом с записью узла", () => {
    record("h1");
    recordHostsUnavailable(writer("n1", "b2"), { reason: "hosts_list_empty" });
    expect(read(true, "n1", "b2")).toEqual({
      pending: true, hosts: [view("h1", ["g2_unverified"], 100, false)],
      node: { current: true, result: "hosts_unavailable", reasons: ["hosts_list_empty"], at: 100 },
    });
  });

  it("(13) чтение не пишет: событий +0", () => {
    record("h1");
    const before = journal();
    read(true);
    expect(journal()).toEqual(before);
  });
});

describe("текущая запись и история (ревью T1408)", () => {
  const breakEvents = () => st.port.run("CREATE TRIGGER no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'no'); END");
  const failingRecord = (hostId: string, bootId: string) =>
    expect(
      recordHostPreflight(writer("n1", bootId), {
        preflight: pre(hostId, ["same_server"]), collected: { unverified: [], permissions: [], unanswered: [] }, hostProbe: "disabled",
      }),
    ).toMatchObject({ ok: false });

  it("(16) запись запуска b2 отказала: запись b1 — история, для решений её нет", () => {
    record("h1");
    breakEvents();
    failingRecord("h1", "b2");
    expect(read(false, "n1", "b2")).toEqual({ pending: false, hosts: [view("h1", ["g2_unverified"], 100, false)], node: null });
    expect(current("b2", "h1")).toBeNull();
    expect(read().hosts).toEqual([view("h1")]);
    expect(current("b1", "h1")).toEqual(view("h1"));
  });

  it("(16) запуск b2 записал успешно: запись текущая и несёт значения второго", () => {
    record("h1");
    now = 200;
    record("h1", ["same_server"], "n1", "b2");
    const second = view("h1", ["same_server", "g2_unverified"], 200);
    expect(read(false, "n1", "b2").hosts).toEqual([second]);
    expect(current("b2", "h1")).toEqual(second);
    expect(journal()).toHaveLength(2);
  });

  it("(17) host исчез из списка: его запись — история", () => {
    record("h1");
    record("h2");
    record("h1", ["g2_unverified"], "n1", "b2");
    expect(read(false, "n1", "b2").hosts.map((h) => [h.hostId, h.current])).toEqual([["h1", true], ["h2", false]]);
    expect(current("b2", "h2")).toBeNull();
  });

  it("(18) список host в b2 отклонён: запись узла текущая, прежняя запись host — история", () => {
    record("h1");
    recordHostsUnavailable(writer("n1", "b2"), { reason: "hosts_list_failed" });
    expect(read(false, "n1", "b2")).toEqual({
      pending: false, hosts: [view("h1", ["g2_unverified"], 100, false)],
      node: { current: true, result: "hosts_unavailable", reasons: ["hosts_list_failed"], at: 100 },
    });
    expect(read(false, "n1", "b3").node).toMatchObject({ current: false });
  });

  it("строки нет либо она чужого узла: текущей записи нет", () => {
    record("h1", ["g2_unverified"], "n2");
    expect(current("b1", "h1")).toBeNull();
    expect(current("b1", "h1", "n2")).not.toBeNull();
  });

  it("строка без события этого запуска — не текущая", () => {
    st.port.run(
      "INSERT INTO host_environment (node_id, host_id, env_mode, isolation, at, created_at, updated_at, created_by) VALUES ('n1', 'h1', 'P', 'gateway_only', 7, 7, 7, 'x')",
    );
    expect(read().hosts).toMatchObject([{ current: false }]);
    expect(current("b1", "h1")).toBeNull();
  });
});

/** Считает запросы чтения, чтобы увидеть запрос на каждый host. */
const counting = (inner: UnitOfWork) => {
  const queries: string[] = [];
  const read: UnitOfWork["read"] = (fn) =>
    inner.read((reader) =>
      fn({
        get: (sql, params) => (queries.push(sql), reader.get(sql, params)),
        all: (sql, params) => (queries.push(sql), reader.all(sql, params)),
      } as SqlReader),
    );
  return { queries, uow: { read } };
};

describe("(13) рост по числу host и событий (README §2.5б)", () => {
  it("один запрос по журналу при любом числе host, всё в одном снимке", () => {
    for (const hosts of [1, 50]) {
      for (let i = 0; i < hosts; i++) record(`h${i}`);
      const counted = counting(uow);
      let reads = 0;
      const once = { read: <T>(fn: (reader: SqlReader) => T): T => (reads++, counted.uow.read(fn)) };
      expect(readEnvironment(once, "n1", "b1", false).hosts).toHaveLength(hosts);
      expect(counted.queries.filter((sql) => /\bFROM event\b/.test(sql))).toHaveLength(1);
      expect([counted.queries.length, reads]).toEqual([2, 1]);
    }
  });

  /** Читатель без базы: меряется только разбор строк самим чтением. */
  const synthetic = (hosts: number, perHost: number) => {
    const rows = Array.from({ length: hosts }, (_, i) => ({
      host_id: `h${i}`, env_mode: "P", isolation: "gateway_only", method: "unavailable", evidence_level: "none", at: 1,
    }));
    const events = Array.from({ length: hosts * perHost }, (_, i) => ({
      payload_json: JSON.stringify({ host_id: `h${i % hosts}`, host_probe: "disabled", reasons: ["g2_unverified"], unverified: [] }),
      result: "ok", correlation_id: "b1", source_ts: i,
    }));
    const reader = { get: () => undefined, all: (sql: string) => (/\bFROM event\b/.test(sql) ? events : rows) } as unknown as SqlReader;
    return { read: <T>(fn: (r: SqlReader) => T): T => fn(reader) };
  };

  it.each([
    ["host", (size: number) => synthetic(size, 1)],
    ["событий", (size: number) => synthetic(4, size / 4)],
  ])("время растёт линейно по числу %s", { timeout: HANG_MS }, (_name, source) => {
    expectLinearGrowth(
      (size) => {
        const prepared = source(size);
        return () => void readEnvironment(prepared, "n1", "b1", false);
      },
      { sizes: [2048, 4096, 8192, 16_384] },
    );
  });
});
