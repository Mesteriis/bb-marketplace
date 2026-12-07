// Renders the zone UI the way a thread shows it: a thread column with the
// banner above a composer, optionally the side panel on the right, or the
// blocking question in place of the composer. `#state=...&theme=dark` picks
// what to show; scripts/zone-shot.mjs drives it.
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ASK_RENDERER, AskInteraction } from "../../zone/ask-interaction";
import { ZoneBanner } from "../../zone/banner";
import { setFocus } from "../../zone/focus";
import { ZonePanel } from "../../zone/panel";
import { ReviewButton, ReviewPanel } from "../../zone/review-button";
import { harness, THREAD } from "./state";

const state = harness.params.get("state") ?? "banner";
if (harness.params.get("theme") === "dark") document.documentElement.classList.add("dark");

/** The panel each state opens beside the thread, and the item it is on. */
const PANELS: Record<string, { viewId: number; itemId: string }> = {
  long: { viewId: 2, itemId: "setup" },
  task: { viewId: 3, itemId: "c1" },
  design: { viewId: 4, itemId: "pick" },
  nocomposer: { viewId: 1, itemId: "pub" },
};

const BLOCKING = {
  id: "approve",
  title: "Publish the release to production?",
  question: {
    fields: [
      { id: "how", label: "How", type: "single", options: ["Commit only", "Commit and push"], required: true },
      { id: "also", label: "Also", type: "multi", options: ["Tag it", "Announce it"] },
      { id: "why", label: "Note for the agent", type: "text" },
    ],
  },
};

function Composer() {
  harness.useVersion();
  return (
    <div className="px-3 pb-3">
      <div data-testid="composer-draft" className="min-h-16 whitespace-pre-wrap rounded-lg border border-border bg-background px-3 py-2 text-sm">
        {harness.composer.draft.text === "" ? <span className="text-muted-foreground">Message the agent…</span> : harness.composer.draft.text}
      </div>
    </div>
  );
}

function Thread() {
  const panelOpen = harness.usePanel();
  const wanted = PANELS[state];
  const panel = panelOpen ?? (wanted === undefined ? (state.startsWith("review") ? { turnId: "turn_1" } : null) : { viewId: wanted.viewId });
  useEffect(() => {
    if (wanted !== undefined) setFocus(THREAD, { viewId: wanted.viewId, itemId: wanted.itemId });
  }, [wanted]);
  return (
    <div className="flex h-screen">
      <div className="flex min-w-0 flex-1 flex-col justify-end">
        {state.startsWith("review") ? (
          <div className="flex-1 px-6 py-4 text-sm">
            <p className="max-w-xl rounded-xl bg-muted px-4 py-3 text-foreground">I moved the header into its own component and the tests pass. Should I open the pull request now?</p>
            <div className="mt-1 flex items-center gap-1" data-testid="action-row">
              <ReviewButton message={{ id: "m1", threadId: THREAD, createdAt: 0, turnId: "turn_1", role: "assistant" }} />
            </div>
          </div>
        ) : (
          <div className="flex-1 px-6 py-4 text-sm text-muted-foreground">The thread's messages are above.</div>
        )}
        <div className="mx-3 mb-2 overflow-hidden rounded-xl border border-border bg-card" data-testid="composer-card">
          {state === "blocking" ? (
            <AskInteraction
              interaction={{ id: "i1", threadId: THREAD, title: BLOCKING.title, payload: BLOCKING as never, createdAt: 0, expiresAt: null }}
              submit={async () => harness.log("submitted")}
              cancel={async () => harness.log("cancelled")}
            />
          ) : (
            <>
              {/* With no composer on screen there is no banner either: only the panel can be open. */}
              {harness.hasComposer ? (
                <div className="border-b border-border">
                  <ZoneBanner />
                </div>
              ) : null}
              <Composer />
            </>
          )}
        </div>
      </div>
      {panel === null ? null : (
        <aside className="w-[440px] shrink-0 border-l border-border bg-background" data-testid="panel">
          {"turnId" in panel ? <ReviewPanel threadId={THREAD} params={{ turnId: panel.turnId }} /> : <ZonePanel threadId={THREAD} params={{ viewId: panel.viewId }} />}
        </aside>
      )}
    </div>
  );
}

void ASK_RENDERER;
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Thread />
  </StrictMode>,
);
