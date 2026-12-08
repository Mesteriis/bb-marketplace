import { describe, expect, it, vi } from "vitest";
import type { FileContent } from "../data-source";
import { collectTurnRows, turnContent, turnReview, type ReviewDeps } from "./turn-files";

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const b64 = (bytes: Buffer) => bytes.toString("base64");

let seq = 0;
const message = (turnId: string, text: string) => ({ seq: ++seq, scope: { kind: "turn", turnId }, type: "item/completed", data: { item: { type: "agentMessage", text } } });
const change = (turnId: string, ...changes: Array<{ path: string; kind: string; movePath?: string }>) => ({
  seq: ++seq,
  scope: { kind: "turn", turnId },
  type: "item/completed",
  data: { item: { type: "fileChange", changes } },
});
/** Events as the server lists them: newest first. */
const newestFirst = (...rows: Array<{ seq: number }>) => [...rows].sort((a, b) => b.seq - a.seq);

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");

function deps(rows: unknown[], files: Record<string, FileContent>): ReviewDeps & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    list: async ({ beforeSeq, types }) => (beforeSeq === undefined && types.includes("item/completed") ? rows : []),
    roots: async () => ({ workspace: { path: "/ws", hostId: "host1" }, storage: { path: "/store", hostId: "host1" } }),
    read: async ({ target }) => {
      reads.push(target);
      return files[target] ?? { ok: false, error: "file not found" };
    },
  };
}

describe("a turn's content", () => {
  it("takes the turn's last message and the files it changed, in the order they were first changed", () => {
    const rows = newestFirst(
      message("t1", "Earlier reply"),
      change("t1", { path: "/ws/other.ts", kind: "add" }),
      message("t2", "First thought"),
      change("t2", { path: "/ws/a.ts", kind: "add" }, { path: "/ws/b.ts", kind: "add" }),
      change("t2", { path: "/ws/a.ts", kind: "update" }, { path: "/ws/gone.ts", kind: "delete" }),
      message("t2", "All done. Is this right?"),
    );
    expect(turnContent(rows, "t2")).toEqual({ text: "All done. Is this right?", files: ["/ws/a.ts", "/ws/b.ts"] });
  });

  it("a file deleted after it was added is not listed; a moved file is listed at its new path", () => {
    const rows = newestFirst(
      change("t", { path: "/ws/tmp.ts", kind: "add" }, { path: "/ws/old.ts", kind: "add" }),
      change("t", { path: "/ws/tmp.ts", kind: "delete" }, { path: "/ws/old.ts", kind: "update", movePath: "/ws/new.ts" }),
    );
    expect(turnContent(rows, "t").files).toEqual(["/ws/new.ts"]);
  });

  it("ignores rows that are not completed items or that carry no usable data", () => {
    expect(turnContent([null, 3, { scope: { kind: "turn", turnId: "t" }, data: {} }, { scope: { kind: "thread" } }], "t")).toEqual({ text: "", files: [] });
  });
});

describe("reading a turn's events", () => {
  it("pages back until the turn is behind it", async () => {
    const pages = [
      newestFirst(message("t3", "newer"), message("t3", "newer still")),
      newestFirst(change("t2", { path: "/ws/a.ts", kind: "add" }), message("t2", "mine")),
      newestFirst(message("t1", "older")),
    ];
    const list = vi.fn(async (args: { beforeSeq?: string }) => (args.beforeSeq === undefined ? pages[0]! : args.beforeSeq === String(pages[0]!.at(-1)!.seq) ? pages[1]! : pages[2]!));
    const rows = await collectTurnRows(list, "t2", 2);
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls[0]![0]).toEqual({});
    expect(list.mock.calls[1]![0]).toEqual({ beforeSeq: String(pages[0]!.at(-1)!.seq) });
    expect(turnContent(rows, "t2").files).toEqual(["/ws/a.ts"]);
  });

  it("stops at a page that is not full", async () => {
    const list = vi.fn(async () => [message("t", "x")]);
    await collectTurnRows(list, "t");
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("the review", () => {
  it("review lists files changed in that turn", async () => {
    const rows = newestFirst(
      change("t1", { path: "/ws/other.ts", kind: "add" }),
      message("t2", "Built it.\n\nShould I open the pull request?"),
      change(
        "t2",
        { path: "/ws/src/a.ts", kind: "add" },
        { path: "/ws/img/shot.png", kind: "add" },
        { path: "/ws/notes.txt", kind: "update" },
        { path: "/ws/old.ts", kind: "delete" },
        { path: "/etc/passwd", kind: "update" },
      ),
    );
    const d = deps(rows, {
      "/ws/src/a.ts": { ok: true, content: "const a = 1;\nconst b = 2;\n", encoding: "utf8" },
      "/ws/img/shot.png": { ok: true, content: b64(PNG), encoding: "base64" },
      "/ws/notes.txt": { ok: true, content: lines(55), encoding: "utf8" },
    });
    const review = await turnReview(d, "t2");
    expect(review.found).toBe(true);
    expect(review.ask).toBe("Should I open the pull request?");
    expect(review.question).toBe(true);
    expect(review.hostId).toBe("host1");
    expect(review.files.map((file) => [file.name, file.openable])).toEqual([
      ["src/a.ts", true],
      ["img/shot.png", true],
      ["notes.txt", true],
      ["/etc/passwd", false],
    ]);
    expect(review.files[0]!.preview).toEqual({ kind: "text", text: "const a = 1;\nconst b = 2;", truncated: false });
    expect(review.files[1]!.preview).toEqual({ kind: "image", dataUrl: `data:image/png;base64,${b64(PNG)}` });
    const notes = review.files[2]!.preview;
    expect(notes.kind === "text" && notes.text.split("\n")).toHaveLength(40);
    expect(notes).toMatchObject({ kind: "text", truncated: true });
    expect(review.files[3]!.preview).toEqual({ kind: "none", note: "Outside this thread's workspace; not shown." });
    // The path outside the workspace is never read.
    expect(d.reads).not.toContain("/etc/passwd");
    expect(review.more).toBe(0);
  });

  it("files in the thread's storage are shown and a path with .. cannot leave the workspace", async () => {
    const rows = newestFirst(
      change("t", { path: "/store/report.md", kind: "add" }, { path: "/ws/../etc/shadow", kind: "add" }, { path: "../secret.txt", kind: "add" }, { path: "docs/x.md", kind: "add" }),
    );
    const d = deps(rows, {
      "/store/report.md": { ok: true, content: "# Report", encoding: "utf8" },
      "/ws/docs/x.md": { ok: true, content: "relative", encoding: "utf8" },
    });
    const review = await turnReview(d, "t");
    expect(review.files.map((file) => [file.name, file.openable])).toEqual([
      ["/store/report.md", true],
      ["/etc/shadow", false],
      ["/secret.txt", false],
      ["docs/x.md", true],
    ]);
    expect(d.reads).toEqual(["/store/report.md", "/ws/docs/x.md"]);
  });

  it("shows only png, jpeg, gif and webp as pictures, and by their bytes, not their names", async () => {
    const rows = newestFirst(
      change("t", { path: "/ws/fake.png", kind: "add" }, { path: "/ws/logo.svg", kind: "add" }, { path: "/ws/photo.webp", kind: "add" }),
    );
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP")]);
    const d = deps(rows, {
      "/ws/fake.png": { ok: true, content: b64(Buffer.from(svg)), encoding: "base64" },
      "/ws/logo.svg": { ok: true, content: svg, encoding: "utf8" },
      "/ws/photo.webp": { ok: true, content: b64(webp), encoding: "base64" },
    });
    const previews = (await turnReview(d, "t")).files.map((file) => file.preview);
    expect(previews[0]).toEqual({ kind: "none", note: "Not a picture this view can show. Use Open to inspect it." });
    // An SVG is text here: shown as source, never as a picture.
    expect(previews[1]).toEqual({ kind: "text", text: svg, truncated: false });
    expect(previews[2]).toEqual({ kind: "image", dataUrl: `data:image/webp;base64,${b64(webp)}` });
  });

  it("binary and unreadable files get a note, not garbage", async () => {
    const rows = newestFirst(change("t", { path: "/ws/a.bin", kind: "add" }, { path: "/ws/b.zip", kind: "add" }, { path: "/ws/link", kind: "add" }));
    const d = deps(rows, {
      "/ws/a.bin": { ok: true, content: "ab\u0000cd", encoding: "utf8" },
      "/ws/b.zip": { ok: true, content: b64(Buffer.from([80, 75, 3, 4])), encoding: "base64" },
    });
    expect((await turnReview(d, "t")).files.map((file) => file.preview)).toEqual([
      { kind: "none", note: "Binary file. Use Open to inspect it." },
      { kind: "none", note: "Binary file. Use Open to inspect it." },
      { kind: "none", note: "Not readable from here. Use Open to inspect it." },
    ]);
  });

  it("shows ten files and counts the rest", async () => {
    const rows = newestFirst(change("t", ...Array.from({ length: 13 }, (_, i) => ({ path: `/ws/f${i}.txt`, kind: "add" }))));
    const review = await turnReview(deps(rows, {}), "t");
    expect(review.files).toHaveLength(10);
    expect(review.more).toBe(3);
  });

  it("reads at most three files per review (the SDK cannot tell a file's size before reading it); the rest keep their name and Open", async () => {
    const rows = newestFirst(change("t", ...Array.from({ length: 5 }, (_, i) => ({ path: `/ws/f${i}.txt`, kind: "add" }))));
    const files = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`/ws/f${i}.txt`, { ok: true, content: "x", encoding: "utf8" } as FileContent]));
    const d = deps(rows, files);
    const review = await turnReview(d, "t");
    expect(d.reads).toEqual(["/ws/f0.txt", "/ws/f1.txt", "/ws/f2.txt"]);
    expect(review.files.map((file) => [file.name, file.openable, file.preview.kind])).toEqual([
      ["f0.txt", true, "text"],
      ["f1.txt", true, "text"],
      ["f2.txt", true, "text"],
      ["f3.txt", true, "none"],
      ["f4.txt", true, "none"],
    ]);
    expect(review.files[3]!.preview).toEqual({ kind: "none", note: "Too many files to preview here. Use Open to inspect it." });
  });

  it("a file the read reports as over the size cap is named, not shown, and keeps Open", async () => {
    const rows = newestFirst(change("t", { path: "/ws/huge.log", kind: "add" }));
    const d = deps(rows, { "/ws/huge.log": { ok: false, error: "300000000 bytes is over the 1000000-byte limit" } });
    expect((await turnReview(d, "t")).files).toEqual([
      { path: "/ws/huge.log", name: "huge.log", openable: true, preview: { kind: "none", note: "File is too large to preview here. Use Open to inspect it." } },
    ]);
  });

  it("an unknown turn or no events: nothing found", async () => {
    expect(await turnReview(deps([], {}), "nope")).toEqual({ found: false, ask: "", question: false, hostId: "host1", files: [], more: 0 });
    const other = newestFirst(message("t1", "x"));
    expect((await turnReview(deps(other, {}), "t2")).found).toBe(false);
  });

  it("a turn with a reply and no files still has its question", async () => {
    const review = await turnReview(deps(newestFirst(message("t", "Which one?")), {}), "t");
    expect(review).toMatchObject({ found: true, ask: "Which one?", question: true, files: [] });
  });

  it("a thread with no workspace shows names without previews", async () => {
    const rows = newestFirst(change("t", { path: "/ws/a.ts", kind: "add" }));
    const d = { ...deps(rows, {}), roots: async () => ({ workspace: null, storage: null }) };
    const review = await turnReview(d, "t");
    expect(review.hostId).toBeNull();
    expect(review.files).toEqual([{ path: "/ws/a.ts", name: "/ws/a.ts", openable: false, preview: { kind: "none", note: "Outside this thread's workspace; not shown." } }]);
  });
});

/** A thread's event log as the server serves it: `types`, `afterSeq`, `beforeSeq`, `order` and `limit` all apply. */
function eventLog(rows: Array<{ seq: number; type: string }>) {
  const calls: Array<Record<string, unknown>> = [];
  const list: ReviewDeps["list"] = async (args) => {
    calls.push({ ...args });
    let found = rows.filter((row) => args.types.includes(row.type));
    if (args.afterSeq !== undefined) found = found.filter((row) => row.seq > Number(args.afterSeq));
    if (args.beforeSeq !== undefined) found = found.filter((row) => row.seq < Number(args.beforeSeq));
    found = [...found].sort((a, b) => (args.order === "asc" ? a.seq - b.seq : b.seq - a.seq));
    return found.slice(0, 100);
  };
  return { list, calls };
}
const started = (turnId: string, data: object = {}) => ({ seq: ++seq, scope: { kind: "turn", turnId }, type: "turn/started", data });

describe("the review of a turn far back in the thread", () => {
  it("shows the files of a turn older than 600 events, not 'nothing changed'", async () => {
    // t-old: started, a reply and a changed file; then 20 turns of 70 item events each (1400 events).
    const log: Array<{ seq: number; type: string }> = [started("t-old"), message("t-old", "Is this the file you wanted?"), change("t-old", { path: "/ws/old.ts", kind: "add" })];
    for (let turn = 0; turn < 20; turn++) {
      log.push(started(`t${turn}`));
      for (let i = 0; i < 70; i++) log.push(message(`t${turn}`, `step ${i}`));
    }
    const { list, calls } = eventLog(log);
    const d = { ...deps([], { "/ws/old.ts": { ok: true, content: "old", encoding: "utf8" } }), list };
    const review = await turnReview(d, "t-old");
    expect(review.found).toBe(true);
    expect(review.ask).toBe("Is this the file you wanted?");
    expect(review.files.map((file) => file.name)).toEqual(["old.ts"]);
    // The turn's start and the next turn's are found among turn starts only (one small page each), then its own events are read: three reads, not the 15 pages back.
    expect(calls.map((call) => (call.types as string[]).join())).toEqual(["turn/started", "turn/started", "item/completed"]);
  });

  it("reads forward from the turn's start and stops where the next turn begins", async () => {
    const log: Array<{ seq: number; type: string }> = [started("a"), message("a", "first"), started("b"), message("b", "second"), change("b", { path: "/ws/b.ts", kind: "add" })];
    const { list } = eventLog(log);
    const d = { ...deps([], { "/ws/b.ts": { ok: true, content: "b", encoding: "utf8" } }), list };
    const review = await turnReview(d, "a");
    expect(review.ask).toBe("first");
    expect(review.files).toEqual([]);
  });

  it("a nested turn's events inside the turn do not end it: the parent's final reply is still read", async () => {
    const log: Array<{ seq: number; type: string }> = [
      started("parent"),
      message("parent", "Working on it."),
      started("child", { parentToolCallId: "call_1" }),
      message("child", "child says hi"),
      change("child", { path: "/ws/child.ts", kind: "add" }),
      message("parent", "All done. Anything else?"),
      started("next"),
      message("next", "later"),
    ];
    const { list } = eventLog(log);
    const review = await turnReview({ ...deps([], { "/ws/child.ts": { ok: true, content: "c", encoding: "utf8" } }), list }, "parent");
    expect(review.ask).toBe("All done. Anything else?");
    expect(review.files).toEqual([]);
  });

  it("a turn of more than 3000 events keeps its last reply and its late changes", async () => {
    const log: Array<{ seq: number; type: string }> = [started("long"), change("long", { path: "/ws/early.ts", kind: "add" })];
    for (let i = 0; i < 3100; i++) log.push(message("long", `step ${i}`));
    log.push(change("long", { path: "/ws/early.ts", kind: "delete" }, { path: "/ws/late.ts", kind: "add" }));
    log.push(message("long", "Finished. Ship it?"));
    const { list } = eventLog(log);
    const review = await turnReview({ ...deps([], { "/ws/late.ts": { ok: true, content: "late", encoding: "utf8" } }), list }, "long");
    expect(review.ask).toBe("Finished. Ship it?");
    expect(review.files.map((file) => file.name)).toEqual(["late.ts"]);
  });

  it("a turn start without a turn scope falls back to the newest events", async () => {
    const log: Array<{ seq: number; type: string }> = [{ seq: ++seq, type: "turn/started", scope: { kind: "thread" }, data: {} } as never, message("t", "Is this fine?")];
    const { list } = eventLog(log);
    const review = await turnReview({ ...deps([], {}), list }, "t");
    expect(review.ask).toBe("Is this fine?");
  });
});
