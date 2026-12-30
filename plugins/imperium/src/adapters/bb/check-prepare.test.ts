// P7-14, выходы (5), (6) и проверки (18)–(22): допуск раньше чтений хоста, по чтению на путь, диск без `ref`.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acceptanceOperations, SCOPE, withHistory, worker } from "../../../tests/support/acceptance-kit.ts";
import { checkWorld } from "../../../tests/support/check-host.ts";
import { agent, OWNER } from "../../../tests/support/ops-kit.ts";
import type { CommandActor } from "../../core/application/envelope.ts";
import { shownPayload } from "../../../tests/support/shown-payload.ts";

let w: ReturnType<typeof checkWorld>;
function start(options: Parameters<typeof checkWorld>[0] = {}) {
  w?.close();
  w = checkWorld(options);
  w.add();
  w.submit();
}
beforeEach(() => start());
afterEach(() => w.close());

const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const payload = () => JSON.parse(w.k.rows<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'check.run' ORDER BY seq DESC LIMIT 1")[0]!.payload_json);

describe("чтения хоста", () => {
  it("(1) тред, окружение, файл с диска без ref, версии — и всё", async () => {
    expect((await w.verify()).status).toBe("ok");
    expect(w.calls).toEqual([
      { method: "threads.get", args: { threadId: "th1" } },
      { method: "environments.get", args: { environmentId: "env1" } },
      { method: "files.read", args: { hostId: "h1", rootPath: "/w/t1", path: "/w/t1/REPORT.md" } },
      { method: "system.version", args: {} },
      { method: "hosts.get", args: { hostId: "h1" } },
    ]);
    expect(w.k.row("SELECT simulated FROM check_run")).toEqual({ simulated: 0 });
    expect(JSON.parse(w.k.row("SELECT environment_json FROM evidence")!.environment_json as string)).toEqual({ bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" });
  });

  it("(18) панель без подписи, агент, CLI — отказ, чтений 0", async () => {
    for (const actor of [UNSIGNED, agent("exec"), { kind: "user", id: "cli-user", via: "cli", assurance: "A0" } as CommandActor]) {
      expect((await w.verify({}, actor)).status).toBe("rejected");
    }
    expect([w.calls, w.count("check_run")]).toEqual([[], 0]);
  });

  it("(19), (20) повтор принятой команды — сохранённый ответ без чтений; иное тело — command_id_reused без чтений", async () => {
    const command_id = w.nextId();
    const rev = w.rev();
    const first = await w.verify({ command_id, expected_rev: rev });
    const before = w.calls.length;
    expect(await w.verify({ command_id, expected_rev: rev })).toEqual(first);
    expect(await w.verify({ command_id, expected_rev: rev, payload: { x: 1 } })).toMatchObject({ error: { code: "command_id_reused" } });
    expect(await w.verify({ command_id })).toMatchObject({ error: { code: "command_id_reused" } });
    expect([w.calls.length, w.count("check_run")]).toEqual([before, 1]);
  });

  it("(21) задача не в review — task_not_in_review, чтений 0", async () => {
    w.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    expect(await w.verify()).toMatchObject({ error: { code: "task_not_in_review" } });
    expect(w.calls).toEqual([]);
  });

  it("(22) два критерия одного пути — одно чтение файла", async () => {
    w.close();
    w = checkWorld();
    w.add("REPORT.md");
    w.add("REPORT.md", { text: "второй" });
    w.submit();
    expect((await w.verify()).status).toBe("ok");
    expect(w.reads("files.read")).toHaveLength(1);
    expect(w.count("check_result")).toBe(2);
  });
});

describe("ответы хоста", () => {
  const only = async (expected: Record<string, unknown>) => {
    expect((await w.verify()).status).toBe("ok");
    expect(payload().criteria[0]).toMatchObject(expected);
  };

  it("файла нет (ENOENT) → fail, file_missing", async () => {
    w.host.files = {};
    await only({ result: "fail", reason: "file_missing" });
  });

  it.each([
    ["путь наружу", Object.assign(new Error("escapes read root"), { status: 400, code: "invalid_path" })],
    ["обрыв", new Error("socket hang up")],
    ["404 без ENOENT", Object.assign(new Error("not found"), { status: 404, code: "thread_not_found" })],
  ])("%s → inconclusive, read_failed", async (_name, error) => {
    w.host.read = () => Promise.reject(error);
    await only({ result: "inconclusive", reason: "read_failed" });
  });

  it("предел ожидания → inconclusive, read_failed", async () => {
    start({ timeoutMs: 20 });
    w.host.read = () => new Promise(() => undefined);
    await only({ result: "inconclusive", reason: "read_failed" });
  });

  it("ответ без отпечатка и размера → inconclusive, read_failed", async () => {
    w.host.read = async (path) => ({ path, content: "Готово", contentEncoding: "utf8" });
    await only({ result: "inconclusive", reason: "read_failed" });
  });

  it.each([
    ["окружения у треда нет", () => void (w.host.environmentId = null)],
    ["пути рабочей копии нет", () => void (w.host.environment = { hostId: "h1", path: "" })],
    ["окружение на другом host", () => void (w.host.environment = { hostId: "h2", path: "/w/t1" })],
  ])("%s → blocked, файлы не читаются", async (_name, arrange) => {
    arrange();
    await only({ result: "blocked", reason: "workspace_unavailable" });
    expect(w.reads("files.read")).toEqual([]);
  });

  it("(D925) версия BB неизвестна → record_incomplete, доказательств 0", async () => {
    w.host.bbVersion = null;
    await only({ result: "inconclusive", reason: "record_incomplete" });
    expect(w.count("evidence")).toBe(0);
  });

  it("(D1392) host ответил без версии ОС → доказательство есть, версия честно названа неизвестной", async () => {
    w.host.osVersion = null;
    await only({ result: "pass" });
    expect(JSON.parse(w.k.row("SELECT environment_json FROM evidence")!.environment_json as string)).toEqual({ bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "unknown" });
    expect(JSON.parse(w.k.row("SELECT version_sources_json FROM check_run")!.version_sources_json as string)).toEqual({ bb_version: "observed", sdk_version: "build", host_version: "unavailable" });
  });

  it("(D925) версия SDK пуста → record_incomplete", async () => {
    start({ sdkVersion: "" });
    await only({ result: "inconclusive", reason: "record_incomplete" });
  });

  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const answer = (content: string, sha256: string, sizeBytes: number, contentEncoding = "utf8") =>
    void (w.host.read = async (path) => ({ path, content, contentEncoding, sha256, sizeBytes }));
  const TEXT = Buffer.from("Готово, но другое", "utf8");

  it.each([
    ["отпечаток от другого файла", () => answer("Готово, но другое", digest(Buffer.from("x")), TEXT.length)],
    ["размер меньше содержимого", () => answer("Готово, но другое", digest(TEXT), 24)],
    ["содержимое в незнакомой кодировке", () => answer("Готово", digest(Buffer.from("Готово", "utf16le")), 12, "utf16le")],
  ])("%s → blocked, read_failed: не pass и без доказательства", async (_name, arrange) => {
    arrange();
    await only({ result: "blocked", reason: "read_failed" });
    expect([w.count("evidence"), w.k.row("SELECT candidate FROM check_run")]).toEqual([0, { candidate: null }]);
  });

  it("base64 сверяется по байтам файла, а не по строке ответа", async () => {
    w.close();
    w = checkWorld();
    w.add("A.bin", { expect: { kind: "exists" } });
    w.submit();
    const bytes = Buffer.from([0, 255, 1, 254]);
    answer(bytes.toString("base64"), digest(bytes), bytes.length, "base64");
    await only({ result: "pass", reason: null });
  });

  it("копия на месте, файла нет → fail, file_missing: копия спрошена у её host", async () => {
    w.host.files = {};
    await only({ result: "fail", reason: "file_missing" });
    expect(w.reads("hosts.pathsExist")).toEqual([{ hostId: "h1", paths: ["/w/t1"] }]);
  });

  it.each([
    ["удалена", false as const],
    ["не отвечает", "unknown" as const],
    ["не названа в ответе host", "unanswered" as const],
  ])("рабочая копия %s → blocked, workspace_unavailable, а не file_missing", async (_name, rootExists) => {
    w.host.files = {};
    w.host.rootExists = rootExists;
    await only({ result: "blocked", reason: "workspace_unavailable" });
    expect(w.count("evidence")).toBe(0);
  });

  it("обрыв чтения при удалённой копии → blocked, workspace_unavailable", async () => {
    w.host.read = () => Promise.reject(new Error("socket hang up"));
    w.host.rootExists = false;
    await only({ result: "blocked", reason: "workspace_unavailable" });
  });

  it("признак двойника приходит из порта", async () => {
    start({ simulated: true });
    await w.verify();
    expect(w.k.row("SELECT simulated FROM check_run")).toEqual({ simulated: 1 });
  });
});

describe("наблюдение перед task.accept — тем же путём (P7-06b)", () => {
  /** Задача сдана исполнителем, проверена и подтверждена владельцем — всё настоящими командами. */
  async function verified() {
    w.close();
    w = checkWorld({ register: acceptanceOperations });
    const history = withHistory(w);
    w.add();
    expect(history.submitted(worker())).toMatchObject({ status: "ok" });
    expect((await w.verify({ scope: SCOPE })).status).toBe("ok");
    expect(history.command("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    w.calls.length = 0;
  }
  const accept = (over: Parameters<typeof w.envelope>[2] & { payload?: unknown } = {}, actor: CommandActor = OWNER) => {
    const body = w.envelope("task.accept", over.payload ?? shownPayload(w.k.st.port), { scope: SCOPE, ...over });
    return w.prepare.execute(body, w.k.evidence(actor, body));
  };
  const accepted = () => w.count("acceptance");

  it("(S1-9) те же чтения, что у check.run, и принято; ячейка после команды пуста", async () => {
    await verified();
    expect(await accept()).toMatchObject({ status: "ok" });
    expect(w.calls.map((call) => call.method)).toEqual(["threads.get", "environments.get", "files.read", "system.version", "hosts.get"]);
    expect([accepted(), w.prepare.observation()]).toEqual([1, undefined]);
  });

  it("файл изменён после проверки — отказ: содержимое изменилось", async () => {
    await verified();
    w.host.files["/w/t1/REPORT.md"] = "Черновик";
    expect(await accept()).toMatchObject({ error: { code: "acceptance_candidate_changed" } });
    expect(accepted()).toBe(0);
  });

  it("рабочей копии нет — snapshot_unavailable, а не «изменилось»", async () => {
    await verified();
    w.host.files = {};
    w.host.rootExists = false;
    expect(await accept()).toMatchObject({ error: { params: { reason: "snapshot_unavailable" }, retryable: true } });
  });

  it.each([
    ["без доказательства владельца", () => accept({}, UNSIGNED)],
    ["агентом", () => accept({}, worker())],
    ["без expected_rev", () => accept({ expected_rev: null })],
    ["с непустым телом", () => accept({ payload: { x: 1 } })],
    ["без кампании в области", () => accept({ scope: { task: "t1", project: "p1" } })],
  ])("%s — отказ, чтений 0", async (_name, send) => {
    await verified();
    expect((await send()).status).toBe("rejected");
    expect([w.calls, accepted()]).toEqual([[], 0]);
  });

  it("задача не в review — чтений 0", async () => {
    await verified();
    w.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    expect(await accept()).toMatchObject({ error: { code: "transition_denied" } });
    expect(w.calls).toEqual([]);
  });

  it("повтор принятой команды и иное тело под тем же command_id — чтений 0", async () => {
    await verified();
    const command_id = w.nextId();
    const rev = w.rev();
    const first = await accept({ command_id, expected_rev: rev });
    const before = w.calls.length;
    expect(await accept({ command_id, expected_rev: rev })).toEqual(first);
    expect(await accept({ command_id, expected_rev: rev, payload: { x: 1 } })).toMatchObject({ error: { code: "command_id_reused" } });
    expect([w.calls.length, accepted()]).toEqual([before, 1]);
  });
});

describe("ячейка", () => {
  it("снята после команды; прочие команды идут как есть", async () => {
    await w.verify();
    expect(w.prepare.observation()).toBeUndefined();
    const body = w.envelope("criteria.modify", { change: "add", text: "т", check: { path: "A.md", expect: { kind: "exists" } } });
    const before = w.calls.length;
    expect(await w.prepare.execute(body, w.k.evidence(UNSIGNED, body))).toMatchObject({ status: "rejected" });
    expect(w.calls.length).toBe(before);
  });
});
