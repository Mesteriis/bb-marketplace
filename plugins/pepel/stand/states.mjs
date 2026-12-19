// The popover stand's states: one plain object per name, each the answer the
// plugin's `limitStatus` call would give (lib/contract.ts, limitStatusSchema).
// Add a state by adding one entry to STATES; build.sh and shoot.sh pick it up
// from `NAMES`.
//
//   status   what `limitStatus` answers (and what every other call resolves with)
//   rejects  { <rpc method>: "message" } calls the stub fails
//   click    the label of a priority segment the page presses once after mount
//   openWaiting  true: the page unfolds the waiting list once after mount
//   editLimit  true: the page presses the limit number once after mount, opening the field to type it
//
// A state with `view: "cleanup"` mounts the page's Cleanup section instead of the popover (it has no `status`):
//   plan     what `cleanupPlan` answers: { reports }
//   outcome  what `cleanupApply` answers: { results, stale }
//   clicks   steps the page performs in turn after mount: { text } presses the button with that label,
//            { tick } ticks the row whose text contains it

const MINUTE = 60_000;
/** The instant every stand page is frozen at (runtime-shim.mjs): 2026-12-19 12:00 UTC. Same commit, same pixels. */
export const FIXED_NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const NOW = FIXED_NOW;

/** 120 characters, the longest title the popover has to hold. */
const LONG_TITLE = "Investigate why the nightly synchronisation of the accounting ledger fails after the schema migration and plan rollback.";

const family = (n, title, priority, running, share, waiting, mainRunning, settable = true) => ({
  threadId: `thr_main${n}`,
  title,
  priority,
  running,
  share,
  waiting,
  mainRunning,
  settable,
});

/** `heavy`: the 1-based numbers of the subthreads that keep a whole core busy and take two places. */
const subthreads = (count, heavy = []) =>
  Array.from({ length: count }, (_, index) => ({
    threadId: `thr_sub${index + 1}`,
    title: `Subthread ${index + 1}: task ${index + 1}`,
    weight: heavy.includes(index + 1) ? 2 : 1,
  }));

/** A status with the fields every state shares; `over` replaces what differs. */
function status({ limit = 8, running = 0, heavy = [], families, ...over }) {
  return {
    available: true,
    hostId: "local",
    limit,
    ceiling: null,
    automatic: 12,
    auto: true,
    hold: null,
    min: 2,
    max: 12,
    last: { at: NOW - 20 * MINUTE, from: limit + 1, to: limit, source: "rule", cause: "load", load1: 5.2, load5: 4.1, pressure: "normal", thermal: 1, bbShare: 0.4 },
    running: subthreads(running, heavy),
    families,
    queue: null,
    ...over,
  };
}

const THREE = [
  family(1, "Main: plan the release", "high", 2, 4, 1, true),
  family(2, "Main: review mail plugin", "normal", 1, 2, 0, false),
  family(3, "Main: docs sweep", "normal", 0, 2, 0, true),
];

/** Three waiting threads: a full limit, a kept place, and a reason Pepel did not write; one title is the longest. */
const WAITING = [
  { threadId: "thr_wait1", title: "Subthread: index the mail archive", familyId: "thr_main1", cause: "limit", reason: "8 of 8 subthreads running", since: NOW - 4 * MINUTE },
  { threadId: "thr_wait2", title: LONG_TITLE, familyId: "thr_main2", cause: "share", reason: "2 of 2 places of this main thread used; a free place is kept for another", since: NOW - 90 * MINUTE },
  { threadId: "thr_wait3", title: null, familyId: null, cause: null, reason: "held by another limiter", since: NOW - 20_000 },
].sort((a, b) => a.since - b.since);

export const STATES = {
  empty: { status: status({ running: 0, families: [] }) },
  "three-of-eight": { status: status({ running: 3, families: THREE }) },
  full: {
    status: status({
      running: 8,
      families: [1, 2, 3, 4, 5].map((n) =>
        family(n, `Main ${n}: coordinator ${n}`, n === 1 ? "high" : n === 5 ? "background" : "normal", n === 5 ? 0 : 2, n === 5 ? 0 : 2, n === 2 ? 1 : 0, n % 2 === 1),
      ),
    }),
  },
  over: { status: status({ running: 10, families: THREE }) },
  ceiling: { status: status({ limit: 8, ceiling: 4, running: 3, families: THREE }) },
  "long-title": {
    status: status({
      running: 1,
      families: [family(1, LONG_TITLE, "normal", 1, 8, 0, true), family(2, "Main: short", "high", 0, 4, 0, true)],
    }),
  },
  "three-families": {
    status: status({
      running: 4,
      families: [family(1, "Main: urgent fix", "high", 2, 4, 0, true), family(2, "Main: nightly refactor", "normal", 1, 2, 0, true), family(3, "Main: indexing", "background", 1, 0, 0, false)],
    }),
  },
  background: {
    status: status({
      running: 2,
      families: [family(1, "Main: nightly refactor", "normal", 1, 8, 0, true), family(2, "Main: background indexing", "background", 1, 0, 0, true)],
    }),
  },
  "not-settable": {
    status: status({
      running: 2,
      families: [family(1, "Main: plan the release", "normal", 1, 4, 0, true), family(2, "Root that is not a main thread", "normal", 1, 4, 0, false, false)],
    }),
  },
  "priority-error": {
    status: status({ running: 2, families: [family(1, "Main: plan the release", "normal", 2, 8, 0, true)] }),
    rejects: { prioritySet: "That thread is not a main thread." },
    click: "High",
  },
  held: {
    status: status({
      limit: 5,
      running: 3,
      auto: false,
      hold: { limit: 5, until: NOW + 2 * 60 * MINUTE },
      families: THREE,
    }),
  },
  "waiting-collapsed": { status: status({ running: 8, families: THREE, queue: WAITING }) },
  "waiting-open": { status: status({ running: 8, families: THREE, queue: WAITING }), openWaiting: true },
  // A full limit, five families, a long queue and the panel open: the places list must keep two rows.
  "waiting-crowded": {
    status: status({
      running: 8,
      families: [1, 2, 3, 4, 5].map((n) => family(n, `Main ${n}: coordinator ${n}`, n === 1 ? "high" : "normal", 2, 2, n === 2 ? 1 : 0, n % 2 === 1)),
      queue: [...WAITING, ...[4, 5, 6].map((n) => ({ threadId: `thr_wait${n}`, title: `Subthread ${n}: waiting task`, familyId: "thr_main2", cause: "limit", reason: "8 of 8 subthreads running", since: NOW - n * 2 * MINUTE }))].sort((a, b) => a.since - b.since),
    }),
    openWaiting: true,
  },
  // One heavy subthread (places 1–2) and an ordinary one (place 3) under a limit of 4: one place is free.
  heavy: { status: status({ limit: 4, running: 2, heavy: [1], families: [family(1, "Main: plan the release", "normal", 3, 4, 0, true)] }) },
  // The same two subthreads under a limit of 2: the heavy row's second place and the ordinary row are over.
  "heavy-over": { status: status({ limit: 2, running: 2, heavy: [1], families: [family(1, "Main: plan the release", "normal", 3, 2, 0, true)] }) },
  editing: { status: status({ limit: 5, running: 3, families: THREE }), editLimit: true },
};

const CLEANUP_ROW = (id, title, detail, extra = {}) => ({
  id: `finished:${id}`, kind: "finished-subthreads", title, detail, bytes: null, preselected: false, skipped: null, fingerprint: `idle:${id}`, ...extra,
});
const RELEASE_NOTES = CLEANUP_ROW("thr_notes0001", "Draft the release notes", "under Main · idle 45 min");
const LEDGER = CLEANUP_ROW("thr_ledger001", "Migrate the ledger schema", "under Main · idle 52 min · failed");
const SYNC = CLEANUP_ROW("thr_sync00001", LONG_TITLE, "under Main · idle 130 min · unread");
const CLEANUP_PLAN = {
  planId: "11111111-1111-4111-8111-111111111111",
  expiresAt: NOW + 2 * MINUTE,
  reports: [
    {
      kind: "docker-images",
      unavailable: null,
      rows: [{ id: "image:ubuntu:24.04", kind: "docker-images", title: "ubuntu:24.04", detail: "created 2 days ago", bytes: 141_000_000, preselected: false, skipped: null, fingerprint: "sha256:aa" }],
    },
    { kind: "finished-subthreads", unavailable: null, rows: [RELEASE_NOTES, LEDGER, SYNC] },
  ],
};
const CHECK = { text: "Check what can be removed" };
// Ticks come before the click on "Remove selected…"; the confirm step then shows.
Object.assign(STATES, {
  "cleanup-finished": { view: "cleanup", plan: CLEANUP_PLAN, clicks: [CHECK] },
  "cleanup-finished-ticked": {
    view: "cleanup",
    plan: CLEANUP_PLAN,
    clicks: [CHECK, { tick: "Draft the release notes" }, { tick: "Investigate why the nightly" }, { text: "Remove selected…" }],
  },
  "cleanup-finished-done": {
    view: "cleanup",
    plan: CLEANUP_PLAN,
    outcome: {
      expired: false,
      results: [
        { id: RELEASE_NOTES.id, ok: true, detail: "archived" },
        { id: SYNC.id, ok: false, detail: "HTTP 503" },
      ],
      stale: [LEDGER.id],
    },
    clicks: [CHECK, { tick: "Draft the release notes" }, { tick: "Migrate the ledger" }, { tick: "Investigate why the nightly" }, { text: "Remove selected…" }, { text: "Remove" }],
  },
});

export const NAMES = Object.keys(STATES);

/** The newest sampler reading the popover's other sections show; the same in every state. */
export function latestFor(state) {
  return {
    at: NOW,
    thermal: 1,
    cpu: 42,
    load: 0.8,
    memory: { percent: 71, totalBytes: 32e9, usedBytes: 22e9, appBytes: 12e9, wiredBytes: 4e9, compressedBytes: 2e9, swapUsedBytes: 0, pressure: "normal" },
    threads: (state.status?.running ?? []).slice(0, 2).map((thread, index) => ({
      threadId: thread.threadId,
      title: thread.title,
      cpu: 10 - index * 3,
      processes: 3,
      memBytes: 8e8,
      top: null,
    })),
    procs: [{ pid: 1, name: "Safari", cpu: 6 }],
    bb: { cpu: 21, memBytes: 6e9, processes: 40, app: { cpu: 3, memBytes: 1e9, processes: 8 }, threads: { cpu: 18, memBytes: 5e9, processes: 32 } },
  };
}
