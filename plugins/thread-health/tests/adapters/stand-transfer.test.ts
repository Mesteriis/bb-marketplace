// A transfer end to end on a stand: a generated Codex session file with heavy attachments is scanned by the
// real host handlers, diagnosed by the real core, and moved by the real transfer with the real FilesPort.
// Only the BB thread operations are fake, and the "new agent" is played by the test.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFilesPort, type HostClient } from "../../src/adapters/bb/files-port.ts";
import host from "../../src/adapters/bb/host.ts";
import { diagnose } from "../../src/core/diagnose.ts";
import { DEFAULT_THRESHOLDS } from "../../src/core/thresholds.ts";
import { advanceTransfer, startTransfer } from "../../src/core/transfer.ts";
import { createFakes } from "../core/fakes.ts";

const SESSION = "0199aaaa-bbbb-cccc-dddd-eeeeffff0100";
const ATTACHMENT_CHARS = 33_000_000;
const PREFIX = "data:audio/wav;base64,";

let dir: string;
let oldRoot: string;
let newRoot: string;
let harness: ReturnType<typeof experimental_createHostEntryHarness<typeof host.contract, {}>>;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "thread-health-stand-")));
  oldRoot = join(dir, "storage-old");
  newRoot = join(dir, "storage-new");
  await mkdir(oldRoot, { recursive: true });
  await mkdir(newRoot, { recursive: true });
  harness = experimental_createHostEntryHarness(host);
});

afterEach(async () => {
  await harness.experimental_dispose();
  await rm(dir, { recursive: true, force: true });
});

/** A Codex session file whose only content of weight is one synthetic audio attachment of 33 000 000 characters. */
async function writeSession(): Promise<void> {
  const folder = join(dir, "sessions", "2026", "12", "16");
  await mkdir(folder, { recursive: true });
  const attachment = PREFIX + "A".repeat(ATTACHMENT_CHARS - PREFIX.length);
  const record = {
    type: "response_item",
    payload: { type: "custom_tool_call_output", output: [{ type: "input_audio", audio_url: attachment }] },
  };
  const note = { type: "event_msg", payload: { text: "synthetic note" } };
  await writeFile(
    join(folder, `rollout-2026-12-16T10-00-00-${SESSION}.jsonl`),
    [JSON.stringify(note), JSON.stringify(record)].join("\n") + "\n",
  );
}

function realFiles() {
  const client = { call: (method: string, input: unknown) => harness.experimental_call(method as never, input as never) };
  return createFilesPort(client as unknown as HostClient, async () => oldRoot);
}

/** Scan, diagnose, start the transfer, then play the new agent: copy one file and write its manifest. */
async function runToMoved(manifestBytes: number) {
  await writeSession();
  const scan = await harness.experimental_call("scanSession", { sessionId: SESSION, codexHome: dir });
  expect(scan.found).toBe(true);
  const diagnosis = diagnose({ attachments: scan.attachments, turns: [], context: null }, DEFAULT_THRESHOLDS);

  const fakes = createFakes(
    {},
    { digest: [{ kind: "user", createdAt: 1, text: "Собери отчёт по прогонам" }, { kind: "assistant", createdAt: 2, text: "Отчёт собран" }] },
  );
  fakes.ports.autoArchive = false;
  fakes.ports.files = realFiles();
  fakes.threads.old!.storageRoot = oldRoot;
  fakes.threads.new!.storageRoot = newRoot;

  const started = await startTransfer("old", diagnosis, fakes.ports);

  const source = join(oldRoot, "results", "report.txt");
  const target = join(newRoot, "results", "report.txt");
  await mkdir(join(oldRoot, "results"), { recursive: true });
  await mkdir(join(newRoot, "results"), { recursive: true });
  await writeFile(source, "hello world");
  await writeFile(target, "hello world");
  await writeFile(
    join(newRoot, "handoff-copied.json"),
    JSON.stringify({ copied: [{ from: source, to: target, bytes: manifestBytes }], skipped: [] }),
  );
  const finished = await advanceTransfer("old", fakes.ports);
  return { scan, diagnosis, fakes, started, finished, target };
}

describe("a transfer of a thread with a 33 MB history on a stand", () => {
  it("diagnoses the history, writes the digest, verifies the copy and stops at «Автоархивация выключена»", async () => {
    const { scan, diagnosis, fakes, started, finished } = await runToMoved(11);

    expect(scan.attachments).toEqual({
      totalBytes: 33_000_000,
      audio: { count: 1, bytes: 33_000_000 },
      image: { count: 0, bytes: 0 },
      other: { count: 0, bytes: 0 },
    });
    expect(diagnosis.signs.find((sign) => sign.id === "heavy-history")?.severity).toBe("critical");
    expect(diagnosis.showBanner).toBe(true);

    expect(started.step).toBe("waiting-copy");
    expect(started.route).toBe("new-agent");
    expect(started.handoffPath).toBeNull();
    expect(started.digestPath).toBe(join(oldRoot, "thread-health", "digest.md"));
    const digest = await readFile(join(oldRoot, "thread-health", "digest.md"), "utf8");
    expect(digest).toContain("Собери отчёт по прогонам");
    expect(digest).toContain("Отчёт собран");
    expect(fakes.spawned).toHaveLength(1);
    expect(fakes.spawned[0]!.prompt).toContain(join(oldRoot, "thread-health", "digest.md"));

    expect(finished.step).toBe("moved");
    expect(finished.blockedBy).toEqual(["Автоархивация выключена"]);
    expect(fakes.calls.filter((call) => call.startsWith("archive:"))).toEqual([]);
  });

  it("does not archive when the size in the manifest does not match the copy", async () => {
    const { fakes, finished, target } = await runToMoved(12);

    expect(finished.step).toBe("moved");
    expect(finished.blockedBy).toContain(`Размер не совпал: ${target}`);
    expect(fakes.calls.filter((call) => call.startsWith("archive:"))).toEqual([]);
  });
});
