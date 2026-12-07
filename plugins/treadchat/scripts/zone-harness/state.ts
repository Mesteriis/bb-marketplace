// The harness's fake host: one composer, one in-memory zone server, one side
// panel, and the fixtures (built with zone/test-support.ts through the real
// schema). Everything the SDK stubs read lives here.
import { useSyncExternalStore } from "react";
import type { ComposerDraftReplacement, ComposerDraftSnapshot, PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { storedView } from "../../zone/test-support";
import type { StoredView } from "../../zone/store";
import { viewFor } from "../../zone/store";

export const THREAD = "thr_harness";

const params = new URLSearchParams(location.hash.slice(1));

function svg(label: string, color: string): string {
  const body = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${color}"/><rect x="40" y="40" width="560" height="60" rx="8" fill="rgba(255,255,255,.7)"/><rect x="40" y="130" width="340" height="220" rx="8" fill="rgba(255,255,255,.5)"/><text x="320" y="75" font-size="28" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(body)}`;
}

function fixtures(): StoredView[] {
  const ship = storedView(1, THREAD, "2026-12-07T09:00:00Z", {
    title: "Ship it",
    sections: [
      {
        items: [
          { id: "pub", title: "Publish the release", summary: "Tests are green.", question: { fields: [{ id: "steps", label: "Steps", type: "multi", options: ["Commit", "Push", "Open a pull request"] }] } },
          { id: "mode", title: "How careful should the rollout be?", question: { fields: [{ id: "mode", label: "Rollout", type: "single", options: ["Fast", "Staged over a day", "Behind a flag, then staged"] }] } },
        ],
      },
    ],
  });
  const setup = storedView(2, THREAD, "2026-12-07T10:00:00Z", {
    title: "Plan the setup",
    sections: [
      {
        items: [
          {
            id: "setup",
            title: "Set up the new service with a rather long title that has to truncate somewhere sensible",
            summary: "Three questions before I start.",
            badges: [{ label: "Blocking", tone: "warning" }],
            question: {
              fields: [
                { id: "region", label: "Region", type: "single", options: ["eu-west", "us-east"], required: true },
                { id: "extras", label: "Extras", type: "multi", options: ["Metrics", "Tracing", "Alerts"] },
                { id: "note", label: "Anything else?", type: "text" },
              ],
            },
          },
        ],
      },
    ],
  });
  const tasks = storedView(3, THREAD, "2026-12-07T11:00:00Z", {
    title: "Reply to the review",
    sections: [
      {
        title: "Comments",
        items: [
          {
            id: "c1",
            title: "Rename the helper",
            summary: "The reviewer asks for a clearer name.",
            badges: [{ label: "nit", tone: "info" }],
            draft: "Good point, renamed it to `loadZoneViews` in the next commit.",
            draftLabel: "Reply to post",
            evidence: [{ id: "e1", claim: "renamed it to `loadZoneViews`", support: "full", source: "commit abc123" }],
            details: "The helper is used in two places.",
            actions: [
              { type: "message", label: "Post and close", text: "Post this reply: {draft}", primary: true },
              { type: "message", label: "Skip it", text: "Skip comment c1" },
            ],
          },
          { id: "c2", title: "Add a test for the empty state", actions: [{ type: "message", label: "Add it", text: "Add the test" }] },
        ],
      },
    ],
  });
  const design = storedView(4, THREAD, "2026-12-07T12:00:00Z", {
    title: "Pick a design",
    sections: [
      {
        items: [
          {
            id: "pick",
            title: "Which header looks right?",
            summary: "Original first, then two alternatives.",
            variations: [
              { label: "Original", image: "a.png" },
              { label: "Compact", image: "b.png" },
              { label: "Bold", image: "c.png" },
            ],
          },
        ],
      },
    ],
  });
  const done = storedView(
    5,
    THREAD,
    "2026-12-07T08:00:00Z",
    {
      title: "Earlier",
      sections: [
        {
          items: [
            { id: "d1", title: "Answered question", question: { fields: [{ id: "x", label: "X", type: "single", options: ["a", "b"] }] } },
            { id: "d2", title: "Dismissed question", question: { fields: [{ id: "y", label: "Y", type: "single", options: ["a", "b"] }] } },
          ],
        },
      ],
    },
    { d1: "done", d2: "dismissed" },
  );
  const all = [ship, setup, tasks, design, done];
  if (params.get("state") === "many") {
    // Enough open rows that the banner list scrolls, to show its "more below" cue.
    for (let id = 6; id < 9; id++) {
      all.push(
        storedView(id, THREAD, `2026-12-07T1${id - 6}:30:00Z`, {
          title: `Batch ${id}`,
          sections: [{ items: Array.from({ length: 4 }, (_, i) => ({ id: `b${id}-${i}`, title: `Batch ${id} item ${i + 1}`, summary: "One line of context.", actions: [{ type: "message", label: "Go", text: "go" }] })) }],
        }),
      );
    }
  }
  return all;
}

type Listener = () => void;
const versionListeners = new Set<Listener>();
let version = 0;
const bump = () => {
  version++;
  for (const listener of [...versionListeners]) listener();
};

const submitted = new Set<() => void>();
let draft: ComposerDraftSnapshot = { text: "", mentions: [], attachments: [] };
const composer = {
  scope: { kind: "thread", threadId: THREAD },
  key: `thread:${THREAD}`,
  get draft() {
    return draft;
  },
  get text() {
    return draft.text;
  },
  replace(next: ComposerDraftReplacement | ((current: ComposerDraftSnapshot) => ComposerDraftReplacement)) {
    const result = typeof next === "function" ? next(draft) : next;
    if (result === draft) return;
    draft = { text: result.text, mentions: [...result.mentions], attachments: draft.attachments };
    bump();
  },
  onSubmitted: (listener: () => void) => {
    submitted.add(listener);
    return () => submitted.delete(listener);
  },
  isSubmitting: false,
  focus: () => undefined,
  submit: async () => undefined,
} as unknown as PluginComposerApi;

let views = fixtures();
const realtime = new Map<string, Set<(payload: unknown) => void>>();
const panelListeners = new Set<Listener>();
let panel: { viewId: number } | null = null;
const logs: string[] = [];

const requireView = (id: number) => views.find((view) => view.id === id)!;
function setState(viewId: number, itemId: string, state: StoredView["items"][string]["state"], label: string, extra: object = {}): StoredView {
  const stored = requireView(viewId);
  stored.items = { ...stored.items, [itemId]: { state, result: { label, at: new Date().toISOString(), ...extra } } };
  for (const listener of realtime.get("treadchat-zone-changed") ?? []) listener({ threadId: THREAD, viewId });
  return structuredClone(stored);
}

export const harness = {
  params,
  composer,
  hasComposer: params.get("composer") !== "0",
  useVersion: () => useSyncExternalStore((l) => (versionListeners.add(l), () => versionListeners.delete(l)), () => version),
  usePanel: () => useSyncExternalStore((l) => (panelListeners.add(l), () => panelListeners.delete(l)), () => panel),
  setPanel(next: { viewId: number } | null) {
    panel = next;
    for (const listener of [...panelListeners]) listener();
  },
  openTab: ((options: { params?: { viewId: number } }) => {
    harness.setPanel(options.params === undefined ? null : { viewId: options.params.viewId });
    return true;
  }) as never,
  log: (line: string) => logs.push(line),
  logs,
  useRealtime(channel: string, handler: (payload: unknown) => void) {
    // Subscribed for the component's lifetime; the harness never unmounts them mid-run.
    const set = realtime.get(channel) ?? new Set();
    set.add(handler);
    realtime.set(channel, set);
  },
  async rpc(method: string, input: any): Promise<any> {
    switch (method) {
      case "zone_list":
        return { views: structuredClone(views).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)) };
      case "zone_get":
        return structuredClone(requireView(input.viewId));
      case "zone_stage":
        return setState(input.viewId, input.itemId, "staged", "Answer in draft", { draft: input.draft });
      case "zone_unstage": {
        const stored = requireView(input.viewId);
        const { [input.itemId]: _gone, ...rest } = stored.items;
        stored.items = rest;
        return structuredClone(stored);
      }
      case "zone_answered": {
        for (const { viewId, itemId } of input.items) setState(viewId, itemId, "done", "Answered");
        return { views: structuredClone(views.filter((view) => input.items.some((ref: { viewId: number }) => ref.viewId === view.id))) };
      }
      case "zone_dismiss":
        return setState(input.viewId, input.itemId, input.dismissed ? "dismissed" : "open", "Dismissed");
      case "zone_action": {
        const item = viewFor(requireView(input.viewId), THREAD).view.sections.flatMap((s) => s.items).find((i) => i.id === input.itemId)!;
        return setState(input.viewId, input.itemId, "done", item.actions[input.index]?.label ?? "Done");
      }
      case "zone_feedback":
        return setState(input.viewId, input.itemId, "done", "Send feedback", { feedback: { pick: input.pick, notes: input.notes, overall: input.overall } });
      case "zone_image":
        return { dataUrl: svg(["Original", "Compact", "Bold"][input.index] ?? "?", ["#c7d2fe", "#fde68a", "#bbf7d0"][input.index] ?? "#ddd") };
      default:
        throw new Error(`harness: no rpc ${method}`);
    }
  },
};

// For the screenshot script: the owner sends the draft, the agent withdraws an item.
(window as unknown as { __zone: object }).__zone = {
  send() {
    draft = { text: "", mentions: [], attachments: draft.attachments };
    bump();
    for (const listener of [...submitted]) listener();
  },
  withdraw(viewId: number, itemId: string) {
    const stored = requireView(viewId);
    stored.view = { ...stored.view, sections: stored.view.sections.map((section) => ({ ...section, items: section.items.filter((item) => item.id !== itemId) })) };
    const { [itemId]: _gone, ...rest } = stored.items;
    stored.items = rest;
    for (const listener of realtime.get("treadchat-zone-changed") ?? []) listener({ threadId: THREAD, viewId });
  },
};
