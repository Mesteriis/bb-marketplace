// Renders the zone UI the way a thread shows it: a thread column with the
// banner above a composer, optionally the side panel on the right, or the
// blocking question in place of the composer. `#state=...&theme=dark` picks
// what to show; scripts/zone-shot.mjs drives it.
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ASK_RENDERER, AskInteraction } from "../../zone/ask-interaction";
import { Toaster } from "sonner";
import { ZoneActionButton } from "../../zone/action-button";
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

/** A stand-in for one of BB's own icon buttons in the action row: same 28 px box, no label. */
function HostButton({ label, children }: { label: string; children: string }) {
  return (
    <span role="img" aria-label={label} data-host-button className="flex size-7 shrink-0 items-center justify-center rounded-md text-base text-muted-foreground">
      {children}
    </span>
  );
}

/** The composer under the zone: its draft, and the action row with BB's own buttons and the zone's one. */
function Composer({ joined }: { joined: boolean }) {
  harness.useVersion();
  return (
    <div className={joined ? "rounded-xl border border-border bg-card px-3.5 pb-2.5 pt-3" : "px-3 pb-3"}>
      <div data-testid="composer-draft" className="min-h-10 whitespace-pre-wrap text-sm">
        {harness.composer.draft.text === "" ? <span className="text-muted-foreground">Message the agent…</span> : harness.composer.draft.text}
      </div>
      {joined ? (
        <div className="mt-2 flex items-center gap-1 overflow-hidden" data-testid="action-row">
          <HostButton label="Add">+</HostButton>
          <span data-host-button className="flex h-7 shrink-0 items-center rounded-md px-2 text-xs text-muted-foreground">
            Claude Sonnet 5.5 ▾
          </span>
          <HostButton label="Skills">/</HostButton>
          <span className="flex-1" />
          <ZoneActionButton />
          <HostButton label="Microphone">●</HostButton>
          <span data-host-button className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">↑</span>
        </div>
      ) : null}
    </div>
  );
}

function Thread() {
  const panelOpen = harness.usePanel();
  const wanted = PANELS[state];
  // "feed": the panel's default view, the feed of what is unanswered (no item picked).
  const panel = panelOpen ?? (wanted === undefined ? (state.startsWith("review") ? { turnId: "turn_1" } : state.startsWith("feed") ? { viewId: 1 } : null) : { viewId: wanted.viewId });
  useEffect(() => {
    if (wanted !== undefined) setFocus(THREAD, { viewId: wanted.viewId, itemId: wanted.itemId });
  }, [wanted]);
  return (
    <div className="flex h-screen">
      <div className="flex min-w-0 flex-1 flex-col justify-end">
        {state.startsWith("tab") ? (
          <div className="mx-auto w-full max-w-[720px] flex-1 px-6 py-4 text-sm leading-relaxed text-muted-foreground">
            <p className="mb-2">Сборка 0.6.2 готова: тесты 1511/1511, typecheck и build проходят. Осталось решить, что публиковать.</p>
            <p>Выложил вопросы во вкладку «Ждут ответа».</p>
          </div>
        ) : state.startsWith("review") ? (
          <div className="flex-1 px-6 py-4 text-sm">
            <p className="max-w-xl rounded-xl bg-muted px-4 py-3 text-foreground">I moved the header into its own component and the tests pass. Should I open the pull request now?</p>
            <div className="mt-1 flex items-center gap-1" data-testid="action-row">
              <ReviewButton message={{ id: "m1", threadId: THREAD, createdAt: 0, turnId: "turn_1", role: "assistant" }} />
            </div>
          </div>
        ) : (
          <div className="flex-1 px-6 py-4 text-sm text-muted-foreground">The thread's messages are above.</div>
        )}
        {state === "blocking" ? (
          <div className="mx-3 mb-2 overflow-hidden rounded-xl border border-border bg-card" data-testid="composer-card">
            <AskInteraction
              interaction={{ id: "i1", threadId: THREAD, title: BLOCKING.title, payload: BLOCKING as never, createdAt: 0, expiresAt: null }}
              submit={async () => harness.log("submitted")}
              cancel={async () => harness.log("cancelled")}
            />
          </div>
        ) : (
          // The banner draws the top of the block and the composer the rest, as BB lays a bare banner over its composer.
          <div className="mx-auto mb-2 w-full max-w-[880px]" data-testid="composer-card">
            {/* With no composer on screen there is no banner either: only the panel can be open. */}
            {harness.hasComposer ? <div className="mb-2 empty:hidden"><ZoneBanner /></div> : null}
            <Composer joined />
          </div>
        )}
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
    <Toaster position="bottom-right" />
  </StrictMode>,
);
