import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import host from "../../src/adapters/bb/host.ts";

const SESSION = "0199aaaa-bbbb-cccc-dddd-eeeeffff0001";
const OTHER = "0199aaaa-bbbb-cccc-dddd-eeeeffff0002";
const AUDIO = "data:audio/wav;base64,AAAA"; // 26 characters
const IMAGE = "data:image/png;base64,AAAAAA"; // 28 characters
const line = (output: unknown) =>
  JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", output } });

let dir: string;
let harness: ReturnType<typeof experimental_createHostEntryHarness<typeof host.contract, {}>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thread-health-host-"));
  harness = experimental_createHostEntryHarness(host);
});

afterEach(async () => {
  await harness.experimental_dispose();
  await rm(dir, { recursive: true, force: true });
});

async function rollout(sessionId: string, lines: string[], day = "16"): Promise<string> {
  const folder = join(dir, "sessions", "2026", "12", day);
  await mkdir(folder, { recursive: true });
  const path = join(folder, `rollout-2026-12-${day}T10-00-00-${sessionId}.jsonl`);
  await writeFile(path, lines.join("\n") + "\n");
  return path;
}

describe("scanSession", () => {
  it("streams a rollout file and reports attachments", async () => {
    await rollout(SESSION, [
      line([{ type: "input_audio", audio_url: AUDIO }]),
      JSON.stringify({ type: "event_msg", payload: { text: "no attachment here" } }),
      line([{ type: "input_image", image_url: IMAGE }]),
    ]);
    expect(await harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir })).toEqual({
      found: true,
      attachments: {
        totalBytes: 54,
        audio: { count: 1, bytes: 26 },
        image: { count: 1, bytes: 28 },
        other: { count: 0, bytes: 0 },
      },
    });
  });

  it("reports not found", async () => {
    await rollout(OTHER, [line([{ audio_url: AUDIO }])]);
    expect(await harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir })).toEqual({
      found: false,
      attachments: null,
    });
  });

  it("reports not found when the sessions folder does not exist", async () => {
    expect(await harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir })).toEqual({
      found: false,
      attachments: null,
    });
  });

  it("picks the newest of several matching files", async () => {
    await rollout(SESSION, [line([{ audio_url: AUDIO }])], "15");
    await rollout(SESSION, [line([{ image_url: IMAGE }])], "16");
    const result = await harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir });
    expect(result.attachments?.totalBytes).toBe(28);
  });

  it("rejects a session id that could leave the sessions folder", async () => {
    await expect(
      harness.experimental_call("scanSession", { sessionId: "../../etc/passwd", codexHome: dir }),
    ).rejects.toThrow();
    await expect(harness.experimental_call("scanSession", { sessionId: "*", codexHome: dir })).rejects.toThrow();
  });

  it("rejects a relative Codex home", async () => {
    await expect(
      harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: "relative/dir" }),
    ).rejects.toThrow("Codex home must be an absolute path");
  });

  it.skipIf(process.getuid?.() === 0)("rejects when the rollout file cannot be opened", async () => {
    const path = await rollout(SESSION, [line([{ audio_url: AUDIO }])]);
    await chmod(path, 0o000);
    try {
      await expect(harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir })).rejects.toThrow();
    } finally {
      await chmod(path, 0o600);
    }
  });

  it("rejects when the call is aborted while the file is being read", async () => {
    const big = line([{ type: "input_audio", audio_url: AUDIO, filler: "x".repeat(180) }]);
    await rollout(SESSION, Array.from({ length: 150_000 }, () => big));
    const controller = new AbortController();
    const call = harness.experimental_call(
      "scanSession",
      { sessionId: SESSION, codexHome: dir },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 5);
    await expect(call).rejects.toThrow();
  });

  it("stops when the call is aborted", async () => {
    await rollout(SESSION, [line([{ audio_url: AUDIO }])]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir }, { signal: controller.signal }),
    ).rejects.toThrow();
  });
});

describe("exists", () => {
  it("tells a file from a missing one", async () => {
    const path = join(dir, "a.txt");
    await writeFile(path, "x");
    expect(await harness.experimental_call("exists", { path })).toEqual({ exists: true });
    expect(await harness.experimental_call("exists", { path: join(dir, "nope.txt") })).toEqual({ exists: false });
  });
});

describe("verifyCopies", () => {
  let oldRoot: string;
  let newRoot: string;
  let manifestPath: string;

  beforeEach(async () => {
    oldRoot = join(dir, "old");
    newRoot = join(dir, "new");
    manifestPath = join(newRoot, "handoff-copied.json");
    await mkdir(oldRoot, { recursive: true });
    await mkdir(newRoot, { recursive: true });
  });

  const manifest = (copied: unknown[], skipped: unknown[] = []) =>
    writeFile(manifestPath, JSON.stringify({ copied, skipped }));
  const verify = () => harness.experimental_call("verifyCopies", { manifestPath, oldRoot, newRoot });

  it("passes when files and sizes match", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await writeFile(join(newRoot, "a.txt"), "hello");
    await manifest([{ from: join(oldRoot, "a.txt"), to: join(newRoot, "a.txt"), bytes: 5 }]);
    expect(await verify()).toEqual({ ok: true, problems: [], skipped: [] });
  });

  it("lists skipped files without failing", async () => {
    await manifest([], [{ path: join(oldRoot, "big.bin"), bytes: 9_000_000 }]);
    expect(await verify()).toEqual({
      ok: true,
      problems: [],
      skipped: [{ path: join(oldRoot, "big.bin"), bytes: 9_000_000 }],
    });
  });

  it("reports a size mismatch", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await writeFile(join(newRoot, "a.txt"), "hell");
    await manifest([{ from: join(oldRoot, "a.txt"), to: join(newRoot, "a.txt"), bytes: 5 }]);
    expect(await verify()).toEqual({
      ok: false,
      problems: [`Размер не совпал: ${join(newRoot, "a.txt")}`],
      skipped: [],
    });
  });

  it("reports a missing copy and a missing source", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await manifest([
      { from: join(oldRoot, "a.txt"), to: join(newRoot, "a.txt"), bytes: 5 },
      { from: join(oldRoot, "gone.txt"), to: join(newRoot, "gone.txt"), bytes: 1 },
    ]);
    const result = await verify();
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      `Нет файла: ${join(newRoot, "a.txt")}`,
      `Нет файла: ${join(oldRoot, "gone.txt")}`,
      `Нет файла: ${join(newRoot, "gone.txt")}`,
    ]);
  });

  it("reports a broken manifest and a manifest that cannot be read", async () => {
    await writeFile(manifestPath, "{");
    expect(await verify()).toEqual({ ok: false, problems: ["Манифест копирования не читается"], skipped: [] });
    await rm(manifestPath);
    expect(await verify()).toEqual({ ok: false, problems: ["Манифест копирования не читается"], skipped: [] });
  });

  it("still measures the clean entries next to a rejected one", async () => {
    const outside = join(dir, "elsewhere.txt");
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await manifest([
      { from: outside, to: join(newRoot, "x.txt"), bytes: 1 },
      { from: join(oldRoot, "a.txt"), to: join(newRoot, "a.txt"), bytes: 5 },
    ]);
    expect((await verify()).problems).toEqual([
      `Источник вне хранилища старого треда: ${outside}`,
      `Нет файла: ${join(newRoot, "a.txt")}`,
    ]);
  });

  it("reports a relative path and a manifest outside the new root", async () => {
    await manifest([{ from: "old/a.txt", to: join(newRoot, "a.txt"), bytes: 5 }]);
    expect((await verify()).problems).toEqual(["Путь не абсолютный: old/a.txt"]);
    const elsewhere = join(dir, "other-manifest.json");
    await writeFile(elsewhere, JSON.stringify({ copied: [], skipped: [] }));
    expect(await harness.experimental_call("verifyCopies", { manifestPath: elsewhere, oldRoot, newRoot })).toEqual({
      ok: false,
      problems: ["Манифест копирования не читается"],
      skipped: [],
    });
    expect(
      await harness.experimental_call("verifyCopies", { manifestPath: `${newRoot}/../new/handoff-copied.json`, oldRoot, newRoot }),
    ).toEqual({ ok: false, problems: ["Манифест копирования не читается"], skipped: [] });
  });

  it("refuses a link in place of the copied file", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await writeFile(join(dir, "real.txt"), "hello");
    await symlink(join(dir, "real.txt"), join(newRoot, "a.txt"));
    await manifest([{ from: join(oldRoot, "a.txt"), to: join(newRoot, "a.txt"), bytes: 5 }]);
    expect(await verify()).toEqual({ ok: false, problems: [`Не файл: ${join(newRoot, "a.txt")}`], skipped: [] });
  });

  it("cuts a long path in a problem to 300 characters", async () => {
    const long = join(newRoot, "n".repeat(500));
    await manifest([{ from: join(oldRoot, "a.txt"), to: long, bytes: 1 }]);
    const problems = (await verify()).problems;
    expect(problems[1]).toBe(`Нет файла: ${long.slice(0, 300)}…`);
  });

  it("refuses a manifest that is a link or a directory", async () => {
    const unreadable = { ok: false, problems: ["Манифест копирования не читается"], skipped: [] };
    const real = join(dir, "real-manifest.json");
    await writeFile(real, JSON.stringify({ copied: [], skipped: [] }));
    await symlink(real, manifestPath);
    expect(await verify()).toEqual(unreadable);
    await rm(manifestPath);
    await mkdir(manifestPath);
    expect(await verify()).toEqual(unreadable);
  });

  it("checks containment of a target on its real path", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await symlink(oldRoot, join(newRoot, "shadow"));
    const to = join(newRoot, "shadow", "a.txt");
    await manifest([{ from: join(oldRoot, "a.txt"), to, bytes: 5 }]);
    expect(await verify()).toEqual({ ok: false, problems: [`Вне хранилища нового треда: ${to}`], skipped: [] });
  });

  it("accepts a target below a real folder of the new storage", async () => {
    await writeFile(join(oldRoot, "a.txt"), "hello");
    await mkdir(join(newRoot, "sub"));
    await writeFile(join(newRoot, "sub", "a.txt"), "hello");
    await manifest([{ from: join(oldRoot, "a.txt"), to: join(newRoot, "sub", "a.txt"), bytes: 5 }]);
    expect(await verify()).toEqual({ ok: true, problems: [], skipped: [] });
  });

  it("caps the problems at 20 and counts the rest", async () => {
    await manifest(Array.from({ length: 25 }, (_, i) => ({ from: `rel/${i}.txt`, to: join(newRoot, `${i}.txt`), bytes: 1 })));
    const result = await verify();
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(21);
    expect(result.problems[0]).toBe("Путь не абсолютный: rel/0.txt");
    expect(result.problems[19]).toBe("Путь не абсолютный: rel/19.txt");
    expect(result.problems[20]).toBe("и ещё 5");
  });

  it("returns at most 20 skipped entries and reports the rest as one problem", async () => {
    await manifest(
      [],
      Array.from({ length: 25 }, (_, i) => ({ path: join(oldRoot, `big-${i}`), bytes: 9_000_000 })),
    );
    const result = await verify();
    expect(result.ok).toBe(false);
    expect(result.skipped).toHaveLength(20);
    expect(result.skipped[19]).toEqual({ path: join(oldRoot, "big-19"), bytes: 9_000_000 });
    expect(result.problems).toEqual(["Не скопировано ещё каталогов: 5"]);
  });

  it("reports paths outside the roots and does not look at them", async () => {
    const outside = join(dir, "elsewhere.txt");
    await writeFile(outside, "hello");
    await manifest([{ from: outside, to: join(newRoot, "a.txt"), bytes: 5 }]);
    expect(await verify()).toEqual({
      ok: false,
      problems: [`Источник вне хранилища старого треда: ${outside}`],
      skipped: [],
    });
  });
});

describe("writeText", () => {
  it("writes inside the storage root and creates the parent folder", async () => {
    const path = join(dir, "storage", "thread-health", "digest.md");
    expect(await harness.experimental_call("writeText", { path, text: "# выжимка", storageRoot: join(dir, "storage") })).toEqual({
      ok: true,
    });
    expect(await readFile(path, "utf8")).toBe("# выжимка");
  });

  it("refuses a path outside the storage root", async () => {
    const outside = join(dir, "elsewhere.md");
    await expect(
      harness.experimental_call("writeText", { path: outside, text: "x", storageRoot: join(dir, "storage") }),
    ).rejects.toThrow();
    await expect(harness.experimental_call("exists", { path: outside })).resolves.toEqual({ exists: false });
  });

  it("compares path segments, not string prefixes", async () => {
    const sibling = join(dir, "storage-other", "x.md");
    await expect(
      harness.experimental_call("writeText", { path: sibling, text: "x", storageRoot: join(dir, "storage") }),
    ).rejects.toThrow();
  });

  it("refuses traversal out of the storage root", async () => {
    const sneaky = join(dir, "storage", "..", "escaped.md");
    await expect(
      harness.experimental_call("writeText", { path: sneaky, text: "x", storageRoot: join(dir, "storage") }),
    ).rejects.toThrow();
  });

  it("refuses a link that leads out of the storage root", async () => {
    const storage = join(dir, "storage");
    const elsewhere = join(dir, "elsewhere");
    await mkdir(storage, { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    await symlink(elsewhere, join(storage, "link"));
    await expect(
      harness.experimental_call("writeText", { path: join(storage, "link", "x.md"), text: "x", storageRoot: storage }),
    ).rejects.toThrow();
    await writeFile(join(elsewhere, "target.md"), "keep");
    await symlink(join(elsewhere, "target.md"), join(storage, "file.md"));
    await expect(
      harness.experimental_call("writeText", { path: join(storage, "file.md"), text: "x", storageRoot: storage }),
    ).rejects.toThrow();
    expect(await readFile(join(elsewhere, "target.md"), "utf8")).toBe("keep");
  });

  it("creates nothing outside the storage root when a folder in the way is a link", async () => {
    const storage = join(dir, "storage");
    const elsewhere = join(dir, "elsewhere");
    await mkdir(storage, { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    await symlink(elsewhere, join(storage, "link"));
    await expect(
      harness.experimental_call("writeText", { path: join(storage, "link", "deep", "x.md"), text: "x", storageRoot: storage }),
    ).rejects.toThrow();
    await expect(stat(join(elsewhere, "deep"))).rejects.toThrow();
  });

  it("refuses a relative storage root", async () => {
    await expect(
      harness.experimental_call("writeText", { path: "storage/x.md", text: "x", storageRoot: "storage" }),
    ).rejects.toThrow();
  });
});
