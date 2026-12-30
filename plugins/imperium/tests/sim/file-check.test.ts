// P7-14, сквозной литерал и проверки (1), (7), (9), D741: настоящий адаптер над двойником SDK, `simulated = false`.
// Отпечаток файла и кандидат посчитаны `shasum` вне проверяемого кода.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { checkWorld } from "../support/check-host.ts";
import { evidenceComplete } from "../../src/core/quality/criteria.ts";
import { readCriteriaState, taskEvidenceView } from "../../src/core/quality/check-store.ts";
import { candidateOf } from "../../src/core/quality/file-check.ts";

const SHA = "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263";
const CANDIDATE = "files:2b45b48929bf96ff00f5ded4efd15403342a7ae327906353ce61d92e71971661";

let w: ReturnType<typeof checkWorld>;
beforeEach(() => {
  w = checkWorld();
});
afterEach(() => w.close());

const complete = () => w.k.uow.read((rd) => {
  const view = taskEvidenceView(rd, "t1");
  return view === undefined ? false : evidenceComplete(view);
});
const state = () => w.k.uow.read((rd) => readCriteriaState(rd, "t1"));
const ready = () => {
  w.add();
  w.submit();
};

describe("P7-14: сквозной литерал", () => {
  it("критерий → сдача → проверка → закрыто; изменённый файл — новый запуск, не закрыто", async () => {
    w.run("UPDATE task SET rev = 3 WHERE id = 't1'");
    expect(w.add()).toMatchObject({ status: "ok", new_rev: 4 });
    w.submit();
    w.run("UPDATE task SET rev = 9 WHERE id = 't1'");
    expect(await w.verify({ expected_rev: 9 })).toMatchObject({ status: "ok", new_rev: 10 });
    expect(w.reads("files.read")).toEqual([{ hostId: "h1", rootPath: "/w/t1", path: "/w/t1/REPORT.md" }]);
    expect(w.k.row("SELECT run_no, complete, candidate, simulated FROM check_run")).toEqual({ run_no: 1, complete: 1, candidate: CANDIDATE, simulated: 0 });
    expect(w.k.row("SELECT result, sha256, size_bytes FROM check_result")).toEqual({ result: "pass", sha256: SHA, size_bytes: 24 });
    expect(w.k.row("SELECT level, result, source_commit, covers_paths_json AS paths, executor FROM evidence")).toEqual({
      level: "verified_by_run", result: "pass", source_commit: CANDIDATE, paths: '["REPORT.md"]', executor: "imperium:file-check",
    });
    expect(complete()).toBe(true);
    const id = w.criteria()[0]!.id;
    expect(state()).toEqual({ runNo: 1, complete: true, criteria: [{ criterionId: id, version: 1, passed: true }] });

    const first = w.k.rows("SELECT * FROM evidence");
    w.host.files["/w/t1/REPORT.md"] = "Черновик";
    expect((await w.verify({ expected_rev: 10 })).status).toBe("ok");
    expect(w.k.rows<{ run_no: number; candidate: string }>("SELECT run_no, candidate FROM check_run ORDER BY run_no")[1]!.candidate).not.toBe(CANDIDATE);
    expect(w.k.row("SELECT result, reason FROM check_result WHERE run_id <> (SELECT run_id FROM check_run WHERE run_no = 1)")).toEqual({ result: "fail", reason: "text_missing" });
    expect(complete()).toBe(false);
    expect(w.k.rows("SELECT * FROM evidence WHERE source_commit = ?", [CANDIDATE])).toEqual(first);
    // Мы не команда проекта: хост только читали.
    expect(new Set(w.calls.map((call) => call.method))).toEqual(new Set(["threads.get", "environments.get", "files.read", "system.version", "hosts.get"]));
  });

  it("(7) pass, затем нечитаемый файл — прежний pass не действует; новая попытка без запуска — не закрыто", async () => {
    ready();
    await w.verify();
    w.host.read = () => Promise.reject(new Error("socket hang up"));
    await w.verify();
    const id = w.criteria()[0]!.id;
    expect([complete(), state()]).toEqual([false, { runNo: 2, complete: false, criteria: [{ criterionId: id, version: 1, passed: false }] }]);
    w.host.read = undefined;
    await w.verify();
    expect([complete(), state().runNo]).toEqual([true, 3]);
    w.submit("at2", "finished", 2);
    expect([complete(), state()]).toEqual([false, { runNo: null, complete: false, criteria: [{ criterionId: id, version: 1, passed: false }] }]);
  });

  it("D741: двойник порта наблюдения — passed ложно и условие не закрыто", async () => {
    w.close();
    w = checkWorld({ simulated: true });
    ready();
    await w.verify();
    expect([complete(), state().criteria[0]!.passed, state().complete]).toEqual([false, false, true]);
  });

  it("(10) кандидат по свежему наблюдению изменённого файла не равен кандидату запуска", async () => {
    ready();
    await w.verify();
    w.host.files["/w/t1/REPORT.md"] = "Черновик";
    const observation = w.observe("x", {
      "REPORT.md": { kind: "content", path: "/w/t1/REPORT.md", content: "Черновик", contentEncoding: "utf8", sha256: "b".repeat(64), sizeBytes: 16 },
    });
    expect(candidateOf(observation)).not.toBe(CANDIDATE);
    expect(candidateOf(w.observe("x"))).toBe(CANDIDATE);
  });
});

describe("P7-14: сторожа", () => {
  it("(15) критерий в src пишется в одном файле", () => {
    const root = new URL("../../src/", import.meta.url);
    const writers = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      .filter((name) => /INSERT\s+INTO\s+criterion\s*\(/.test(readFileSync(new URL(name, root), "utf8")));
    expect(writers).toEqual(["core/quality/criterion-write.ts"]);
  });
});
