// Fixtures for the zone UI tests and the browser harness (scripts/zone-harness), so no test runner import: a thread composer that keeps its draft as
// text, and stored views built through the real schema. Test-only.
import type { ComposerDraftReplacement, ComposerDraftSnapshot, PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { parseView } from "./schema";
import type { ItemState, StoredView } from "./store";

export interface FakeComposer {
  readonly composer: PluginComposerApi;
  readonly text: () => string;
  /** The owner types: the draft becomes `text` (no mentions). */
  readonly type: (text: string) => void;
  /** BB sends the draft: it is emptied and the submitted listeners hear it. */
  readonly send: () => void;
  /** Whether the owner's focus was last sent to the composer. */
  readonly focused: () => boolean;
}

/** A thread composer with `draft`, `replace` and `onSubmitted`, as BB's has. */
export function fakeComposer(threadId: string): FakeComposer {
  let draft: ComposerDraftSnapshot = { text: "", mentions: [], attachments: [] };
  const submitted = new Set<() => void>();
  let focused = false;
  const handle = {
    scope: { kind: "thread", threadId },
    key: `thread:${threadId}`,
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
    },
    onSubmitted: (listener: () => void) => {
      submitted.add(listener);
      return () => submitted.delete(listener);
    },
    isSubmitting: false,
    focus: () => {
      focused = true;
    },
    submit: async () => undefined,
  };
  return {
    composer: handle as unknown as PluginComposerApi,
    text: () => draft.text,
    type: (text) => {
      draft = { text, mentions: [], attachments: draft.attachments };
    },
    focused: () => focused,
    send: () => {
      draft = { text: "", mentions: [], attachments: draft.attachments };
      for (const listener of [...submitted]) listener();
    },
  };
}

/** A stored view for `threadId` from the view's JSON; `states` sets item states. */
export function storedView(
  id: number,
  threadId: string,
  publishedAt: string,
  json: unknown,
  states: Record<string, ItemState> = {},
): StoredView {
  return {
    id,
    threadId,
    key: `k${id}`,
    view: parseView(json),
    cwd: null,
    publishedAt,
    hiddenAt: null,
    items: Object.fromEntries(Object.entries(states).map(([itemId, state]) => [itemId, { state, result: null }])),
  };
}
