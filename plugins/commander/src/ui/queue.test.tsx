// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { OperationJob } from "../core/model.ts";
import { parentSkipNote } from "../core/retry-note.ts";
import type { JobView } from "./model.ts";
import { Queue } from "./queue.tsx";

// The same icon stand-in as app.test.tsx: the plugin runtime is not available here.
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: ({ name }: { name: string }) => <svg aria-hidden="true" data-test-icon={name} />,
}));

afterEach(cleanup);

function job(state: string, id: string): JobView {
  return {
    id,
    state,
    awaitsOwner: false,
    pendingConflict: null,
    currentItem: null,
    error: null,
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    progress: { itemsDone: 2, itemsTotal: 3, bytesDone: "0", bytesTotal: "3" },
    items: [{ outcome: "done", error: null }, { outcome: "failed", error: "Denied" }, { outcome: "unknown", error: null }],
    plan: {
      id: "123e4567-e89b-42d3-a456-426614174000",
      kind: "copy",
      createdAt: "2026-11-27T00:00:00.000Z",
      initiator: { kind: "owner" },
      sourceEndpoint: "host:from",
      targetEndpoint: "host:to",
      targetDir: { endpoint: "host:to", path: { segments: [] } },
      items: [],
      conflictPolicy: "ask",
      route: "relay-server",
      verify: "size",
      totalBytes: "3",
      digest: "0".repeat(64),
    },
  } as unknown as JobView;
}

const selection = { count: 0, size: "0", destination: "—", fullDestination: "—" };
const handlers = { onInspect: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };

test("offers retry of unfinished items on a failed job and passes the job to it", () => {
  const onRetry = vi.fn();
  const failed = job("failed", "223e4567-e89b-42d3-a456-000000000001");
  render(<Queue id="queue" open selection={selection} jobs={[failed]} endpoints={[]} error={null} loading={false}
    {...handlers} onRetry={onRetry} />);
  fireEvent.click(screen.getByRole("button", { name: "Повторить невыполненное" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect((onRetry.mock.calls[0][0] as OperationJob).id).toBe("223e4567-e89b-42d3-a456-000000000001");
});

test("offers retry for an unknown job", () => {
  render(<Queue id="queue" open selection={selection} jobs={[job("unknown", "223e4567-e89b-42d3-a456-000000000002")]}
    endpoints={[]} error={null} loading={false} {...handlers} onRetry={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Повторить невыполненное" })).toBeDefined();
});

test("offers retry for a completed or cancelled job and not for a running one", () => {
  const ids = ["223e4567-e89b-42d3-a456-000000000003", "223e4567-e89b-42d3-a456-000000000006"];
  render(<Queue id="queue" open selection={selection}
    jobs={[job("completed", ids[0]), job("cancelled", ids[1]), job("running", "223e4567-e89b-42d3-a456-000000000007")]}
    endpoints={[]} error={null} loading={false} {...handlers} onRetry={vi.fn()} />);
  expect(screen.getAllByRole("button", { name: "Повторить невыполненное" })).toHaveLength(2);
});

test("hides retry when the host does not wire it", () => {
  render(<Queue id="queue" open selection={selection} jobs={[job("failed", "223e4567-e89b-42d3-a456-000000000004")]}
    endpoints={[]} error={null} loading={false} {...handlers} />);
  expect(screen.queryByRole("button", { name: "Повторить невыполненное" })).toBeNull();
});

test("says how many files wait for a directory check on a failed job", () => {
  const failed = job("failed", "223e4567-e89b-42d3-a456-000000000005");
  render(<Queue id="queue" open selection={selection} jobs={[failed]} endpoints={[]} error={null} loading={false}
    {...handlers} onRetry={vi.fn()} retryNotes={{ [failed.id]: { kind: "waiting", count: 2 } }} />);
  expect(screen.getByText("2 элемента ждут сверки каталога")).toBeDefined();
});

test("says that nothing is left to retry when the plan is empty", () => {
  const failed = job("completed", "223e4567-e89b-42d3-a456-000000000008");
  render(<Queue id="queue" open selection={selection} jobs={[failed]} endpoints={[]} error={null} loading={false}
    {...handlers} onRetry={vi.fn()} retryNotes={{ [failed.id]: { kind: "nothing" } }} />);
  expect(screen.getByText("Повторять нечего")).toBeDefined();
});

test("hides retry on a finished job with nothing unfinished in its items", () => {
  const finished = { ...job("completed", "223e4567-e89b-42d3-a456-000000000009"),
    items: [{ outcome: "done", error: null }, { outcome: "skipped", error: "Skipped by the owner" }] } as JobView;
  render(<Queue id="queue" open selection={selection} jobs={[finished]} endpoints={[]} error={null} loading={false}
    {...handlers} onRetry={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Повторить невыполненное" })).toBeNull();
});

test("offers retry on a finished job whose skipped item waits on a parent directory", () => {
  const finished = { ...job("failed", "223e4567-e89b-42d3-a456-00000000000a"),
    items: [{ outcome: "done", error: null }, { outcome: "skipped", error: parentSkipNote }] } as JobView;
  render(<Queue id="queue" open selection={selection} jobs={[finished]} endpoints={[]} error={null} loading={false}
    {...handlers} onRetry={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Повторить невыполненное" })).toBeDefined();
});

test("the temporary-name hint gives each unknown item its own path: root, nested, and none for other outcomes", async () => {
  const { tempNameHint } = await import("./queue.tsx");
  const { parsePosix } = await import("../core/path.ts");
  const id = "323e4567-e89b-42d3-a456-426614174000";
  const batch = (paths: string[], outcomes: string[], kind: "rename" | "copy" = "rename") => ({
    id,
    plan: {
      kind,
      items: paths.map((path, index) => ({
        source: { endpoint: "host:x", path: parsePosix(path) },
        target: { endpoint: "host:x", path: parsePosix("/t" + index) },
        kind: "file",
      })),
    },
    items: outcomes.map((outcome) => ({ outcome, error: null })),
  } as unknown as Parameters<typeof tempNameHint>[0]);
  // Index 0 sits in the root, index 1 in /d: the joined paths have no double slash.
  expect(tempNameHint(batch(["/a.txt", "/d/b.txt"], ["unknown", "unknown"]))).toBe(
    "Файлы могли остаться под временными именами: /.commander-323e4567-e89b-42d3-a456-426614174000-0.part, /d/.commander-323e4567-e89b-42d3-a456-426614174000-1.part. Проверьте каталоги: если исходного имени нет, переименуйте файл вручную.",
  );
  expect(tempNameHint(batch(["/a.txt", "/d/b.txt"], ["done", "unknown"]))).toBe(
    "Файлы могли остаться под временными именами: /d/.commander-323e4567-e89b-42d3-a456-426614174000-1.part. Проверьте каталоги: если исходного имени нет, переименуйте файл вручную.",
  );
  expect(tempNameHint(batch(["/a.txt", "/d/b.txt"], ["done", "failed"]))).toBeNull();
  expect(tempNameHint(batch(["/a.txt"], ["unknown"]))).toBeNull();
});

test("a copy or move whose item is unknown names the temporary file beside its TARGET; none for other outcomes, kinds and S3", async () => {
  const { tempNameHint } = await import("./queue.tsx");
  const { parsePosix } = await import("../core/path.ts");
  const id = "323e4567-e89b-42d3-a456-426614174000";
  const job = (kind: string, outcome: string, endpoint = "ftp:5b568675-f842-4a96-83e0-78ae53d96024") => ({
    id,
    plan: { kind, items: [{ source: { endpoint: "host:x", path: parsePosix("/s/a.txt") }, target: { endpoint, path: parsePosix("/media/a.txt") }, kind: "file" }] },
    items: [{ outcome, error: null }],
  } as unknown as Parameters<typeof tempNameHint>[0]);
  expect(tempNameHint(job("copy", "unknown"))).toBe(
    "Недописанный файл мог остаться под временным именем: /media/.commander-323e4567-e89b-42d3-a456-426614174000-0.part. Проверьте каталог назначения и удалите файл вручную, если он не нужен.",
  );
  expect(tempNameHint(job("move", "unknown"))).toContain("/media/.commander-323e4567-e89b-42d3-a456-426614174000-0.part");
  expect(tempNameHint(job("copy", "done"))).toBeNull();
  expect(tempNameHint(job("delete", "unknown"))).toBeNull();
  expect(tempNameHint(job("copy", "unknown", "s3:5b568675-f842-4a96-83e0-78ae53d96024"))).toBeNull();
});

test("an unknown copy to SMB names its temporary file once, in the SMB note, not also in the general one", async () => {
  const { tempNameHint, smbTempHint } = await import("./queue.tsx");
  const { parsePosix } = await import("../core/path.ts");
  const job = {
    id: "323e4567-e89b-42d3-a456-426614174000",
    plan: { kind: "copy", items: [{ source: { endpoint: "host:x", path: parsePosix("/s/a.txt") },
      target: { endpoint: "smb:11111111-1111-4111-8111-111111111111", path: parsePosix("/media/a.txt") }, kind: "file" }] },
    items: [{ outcome: "unknown", error: null }],
  } as unknown as Parameters<typeof tempNameHint>[0];
  expect(tempNameHint(job)).toBeNull();
  expect(smbTempHint(job)).toContain("/media/.commander-323e4567-e89b-42d3-a456-426614174000-0.part");
});

test("a finished batch with pending items says they were returned, not renamed; a running or single rename does not", async () => {
  const { returnedPendingNote } = await import("./queue.tsx");
  const job = (state: string, outcomes: string[], kind: "rename" | "copy" = "rename", count = outcomes.length) => ({
    state,
    plan: { kind, items: Array.from({ length: count }, () => ({})) },
    items: outcomes.map((outcome) => ({ outcome, error: null })),
  } as unknown as Parameters<typeof returnedPendingNote>[0]);
  expect(returnedPendingNote(job("failed", ["failed", "pending"]))).toBe(true);
  expect(returnedPendingNote(job("cancelled", ["pending", "pending"]))).toBe(true);
  expect(returnedPendingNote(job("running", ["done", "pending"]))).toBe(false);
  expect(returnedPendingNote(job("completed", ["done", "done"]))).toBe(false);
  expect(returnedPendingNote(job("failed", ["pending"], "rename", 1))).toBe(false);
});

// --- S14a: a job that waits for the owner to confirm the copy of its archive ---

function archiveJob(state: string, withArchive = true): JobView {
  const base = job(state, "323e4567-e89b-42d3-a456-426614174000") as OperationJob & JobView;
  return {
    ...base,
    error: { code: "consent_required", reason: "archive_copy", message: "The archive must be estimated again", retryable: false },
    plan: { ...base.plan, sourceEndpoint: withArchive ? "archive:123e4567-e89b-42d3-a456-426614174000" : "host:from" },
  } as JobView;
}
const queueProps = { endpoints: [], error: null, loading: false, onInspect: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn(), open: true, id: "q",
  selection: { count: 0, size: "0 Б", destination: "", fullDestination: "" } };

test("an interrupted or pending archive job says the copy needs confirming and offers the button", () => {
  for (const state of ["interrupted", "pending"]) {
    const onConfirmArchive = vi.fn();
    const view = render(<Queue {...queueProps} jobs={[archiveJob(state)]} onConfirmArchive={onConfirmArchive} />);
    expect(screen.getByText("Нужно подтверждение копии архива")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить копию" }));
    expect(onConfirmArchive).toHaveBeenCalledTimes(1);
    expect(onConfirmArchive.mock.calls[0]![0]).toMatchObject({ state });
    view.unmount();
  }
});

test("the confirm button is absent without the wiring, and for an ordinary job with another error", () => {
  render(<Queue {...queueProps} jobs={[archiveJob("interrupted")]} />);
  expect(screen.queryByRole("button", { name: "Подтвердить копию" })).toBeNull();
  cleanup();
  const failed = { ...job("failed", "423e4567-e89b-42d3-a456-426614174000"), error: { code: "internal", message: "x", retryable: false } } as JobView;
  render(<Queue {...queueProps} jobs={[failed]} onConfirmArchive={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Подтвердить копию" })).toBeNull();
});

test("a failed item of an archive job shows the line of its code and reason with the entry name", () => {
  const base = archiveJob("failed") as unknown as OperationJob;
  const jobView = {
    ...base, error: { code: "unsupported", reason: "link_escapes", message: "x", retryable: false },
    plan: { ...base.plan, items: [{ ...base.plan.items[0], source: { endpoint: "archive:123e4567-e89b-42d3-a456-426614174000", path: { segments: [{ t: "ln" }] } } }] },
    items: [{ outcome: "failed", error: "Links in archives are not extracted", code: "unsupported", reason: "link_escapes" }],
  } as unknown as JobView;
  render(<Queue {...queueProps} jobs={[jobView]} />);
  expect(screen.getByText("ln: Ссылка выходит за каталог назначения")).toBeTruthy();
});

test("a card with 5000 refused items shows 50 lines and «ещё 4950»", () => {
  const base = archiveJob("failed") as unknown as OperationJob;
  const source = (index: number) => ({ endpoint: "archive:123e4567-e89b-42d3-a456-426614174000", path: { segments: [{ t: "link" + index }] } });
  const jobView = {
    ...base, error: { code: "unsupported", reason: "link_not_supported", message: "x", retryable: false },
    plan: { ...base.plan, items: Array.from({ length: 5000 }, (_, index) => ({ ...base.plan.items[0], source: source(index) })) },
    items: Array.from({ length: 5000 }, () => ({ outcome: "failed", error: "Links in archives are not extracted", code: "unsupported", reason: "link_not_supported" })),
  } as unknown as JobView;
  render(<Queue {...queueProps} jobs={[jobView]} />);
  expect(screen.getAllByText(/^link\d+: Ссылки при распаковке не поддерживаются$/)).toHaveLength(50);
  expect(screen.getByText("ещё 4950")).toBeTruthy();
  expect(screen.getByText("link0: Ссылки при распаковке не поддерживаются")).toBeTruthy();
  expect(screen.queryByText("link50: Ссылки при распаковке не поддерживаются")).toBeNull();
});

test("exactly 50 refused items show no «ещё» line", () => {
  const base = archiveJob("failed") as unknown as OperationJob;
  const jobView = {
    ...base,
    plan: { ...base.plan, items: Array.from({ length: 50 }, () => ({})) },
    items: Array.from({ length: 50 }, () => ({ outcome: "failed", error: "x", code: "unsupported", reason: "link_escapes" })),
  } as unknown as JobView;
  render(<Queue {...queueProps} jobs={[jobView]} />);
  expect(screen.queryByText(/^ещё /)).toBeNull();
});

test("an unknown copy or move to SMB names the temporary file beside the target; other endpoints and outcomes get no hint", async () => {
  const { smbTempHint } = await import("./queue.tsx");
  const { parsePosix } = await import("../core/path.ts");
  const id = "323e4567-e89b-42d3-a456-426614174000";
  const job = (kind: string, endpoint: string, outcomes: string[]) => ({
    id,
    plan: { kind, items: outcomes.map((_o, index) => ({ source: { endpoint: "host:x", path: parsePosix("/s" + index) }, target: { endpoint, path: parsePosix(index === 0 ? "/t0" : "/d/t1") }, kind: "file" })) },
    items: outcomes.map((outcome) => ({ outcome, error: null })),
  } as unknown as Parameters<typeof smbTempHint>[0]);
  const smb = "smb:11111111-1111-4111-8111-111111111111";
  expect(smbTempHint(job("copy", smb, ["unknown", "done"]))).toContain("/.commander-323e4567-e89b-42d3-a456-426614174000-0.part");
  expect(smbTempHint(job("move", smb, ["done", "unknown"]))).toContain("/d/.commander-323e4567-e89b-42d3-a456-426614174000-1.part");
  expect(smbTempHint(job("copy", smb, ["done", "failed"]))).toBeNull();
  expect(smbTempHint(job("copy", "host:x", ["unknown"]))).toBeNull();
  expect(smbTempHint(job("rename", smb, ["unknown"]))).toBeNull();
});
