// Ported from A2UI Live Cards (MIT, abenjamin765): app.tsx (ReviewButton and the card's file previews and Open button)
// "Review" under an agent reply, and the card it opens in the side panel: the
// agent's question, the files the turn changed with a preview and Open, then
// Approve, Request changes and a field for the owner's own answer. Each button
// sends its message at once (the server sends it); with no composer for the
// thread on screen nothing is sent.
import { memo, useEffect, useRef, useState } from "react";
import {
  experimental_useAppPanel,
  useBbNavigate,
  useRpc,
  type ExperimentalMessageMetadataProps,
  type ExperimentalThreadActionTabProps,
} from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { sheetFor, useBlockAnswers } from "../ui/answerSheet";
import { ComposerBridge } from "../ui/ComposerBridge";
import type { rpcContract } from "./contract";
import { REVIEW_TAB, REVIEW_TITLE, turnIdFrom } from "./panel-tab";
import { changesText, ownAnswerText } from "./review-rules";
import { reportFailure } from "./use-zone";

type Review = z.infer<(typeof rpcContract)["zone_turn_review"]["output"]>;
type ReviewFile = Review["files"][number];

/** "Review" in an agent message's action row; the card shows that message's turn. */
export function ReviewButton({ message }: ExperimentalMessageMetadataProps) {
  const panel = experimental_useAppPanel();
  // A user's message, and a message outside any turn, have no agent reply to review.
  if (message.role !== "assistant" || message.turnId === null) return null;
  const turnId = message.turnId;
  return (
    <button
      type="button"
      title="Review this reply: see the files it changed, then approve, request changes or answer"
      className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onClick={() => panel.openTab({ tab: REVIEW_TAB, params: { turnId }, title: REVIEW_TITLE })}
    >
      <Icon name="ListTodo" className="size-3.5" aria-hidden />
      Review
    </button>
  );
}

/** Pictures show only from an image data URL of a type a review sends; anything else is not drawn. */
const IMAGE_URL = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/** A picture the card does not draw has an empty URL; checked once, when the review arrives. */
function withCheckedImages(review: Review): Review {
  return {
    ...review,
    files: review.files.map((file) =>
      file.preview.kind === "image" && !IMAGE_URL.test(file.preview.dataUrl) ? { ...file, preview: { kind: "image" as const, dataUrl: "" } } : file,
    ),
  };
}

const FileBlock = memo(function FileBlock({ file, hostId }: { file: ReviewFile; hostId: string | null }) {
  const navigate = useBbNavigate();
  const slash = file.name.lastIndexOf("/");
  const base = file.name.slice(slash + 1);
  const dir = slash === -1 ? "" : file.name.slice(0, slash + 1);
  const { preview } = file;
  return (
    <li className="min-w-0 rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium text-foreground" title={file.name}>
            {base}
          </h3>
          {dir === "" ? null : (
            <p className="truncate text-xs text-muted-foreground" title={file.name}>
              {dir}
            </p>
          )}
        </div>
        {file.openable && hostId !== null ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 px-2 text-xs"
            onClick={() => navigate.experimental_openFilePreview({ target: { kind: "host", hostId, path: file.path }, location: null })}
          >
            Open
          </Button>
        ) : null}
      </div>
      {preview.kind === "text" ? (
        <div className="border-t border-border">
          <pre className="m-0 max-h-56 overflow-auto whitespace-pre px-3 py-2 font-mono text-xs leading-relaxed text-foreground">{preview.text}</pre>
          {preview.truncated ? <span className="block px-3 pb-2 text-xs text-muted-foreground">…</span> : null}
        </div>
      ) : preview.kind === "image" ? (
        preview.dataUrl !== "" ? (
          <div className="border-t border-border bg-muted/40 p-2">
            <img src={preview.dataUrl} alt={base} className="mx-auto max-h-64 max-w-full object-contain" />
          </div>
        ) : null
      ) : (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{preview.note}</p>
      )}
    </li>
  );
});

const FIELD =
  "w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

export function ReviewPanel(props: Pick<ExperimentalThreadActionTabProps, "threadId" | "params">) {
  return (
    <>
      <ComposerBridge />
      <ReviewPanelBody {...props} />
    </>
  );
}

function ReviewPanelBody({ threadId, params }: Pick<ExperimentalThreadActionTabProps, "threadId" | "params">) {
  const rpc = useRpc<typeof rpcContract>();
  const turnId = turnIdFrom(params);
  const { composer } = useBlockAnswers(sheetFor(threadId), `review:${turnId ?? ""}`);
  const [review, setReview] = useState<{ turnId: string | null; value: Review | null; error: string | null } | null>(null);
  const [changes, setChanges] = useState("");
  const [own, setOwn] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    if (turnId === null) return;
    let current = true;
    setReview(null);
    setSent(null);
    setApproved(false);
    rpc.call("zone_turn_review", { threadId, turnId }).then(
      (value) => current && setReview({ turnId, value: withCheckedImages(value), error: null }),
      (error: unknown) => current && setReview({ turnId, value: null, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      current = false;
    };
  }, [rpc, threadId, turnId]);

  /** Sends one button's message at once; what was typed is cleared only once it is sent. */
  const send = (kind: "approve" | "changes" | "own", text: string | undefined, clear: () => void) => {
    if (!composer || sending.current) return;
    sending.current = true;
    setBusy(true);
    rpc
      .call("zone_turn_send", { threadId, kind, ...(text === undefined ? {} : { text }) })
      .then((result) => {
        clear();
        setSent(result.text);
        if (kind === "approve") setApproved(true);
      }, reportFailure)
      .finally(() => {
        sending.current = false;
        setBusy(false);
      });
  };

  const ready = review !== null && review.turnId === turnId ? review : null;
  const value = ready?.value ?? null;
  const canChange = changesText(changes) !== null;
  const canAnswer = ownAnswerText(own) !== null;
  const off = !composer || busy;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto px-4 py-4" data-testid="review-card">
      <section aria-label="The agent's reply" className="min-w-0">
        <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{value?.question === false && value.ask !== "" ? "Last reply of this turn" : "The agent asks"}</h2>
        {turnId === null ? (
          <p className="text-sm text-muted-foreground">Nothing changed in this turn.</p>
        ) : ready === null ? (
          <p className="text-sm text-muted-foreground">Reading the turn…</p>
        ) : ready.error !== null ? (
          <p className="text-sm text-destructive">{`Could not read this turn: ${ready.error}`}</p>
        ) : value !== null && value.ask !== "" ? (
          <p className="whitespace-pre-wrap break-words text-sm text-foreground">{value.ask}</p>
        ) : (
          <p className="text-sm text-muted-foreground">This reply has no text.</p>
        )}
      </section>

      {value === null ? null : (
        <section aria-label="Files changed in this turn" className="min-w-0">
          <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Files changed</h2>
          {!value.found ? (
            <p className="text-sm text-muted-foreground">Nothing changed in this turn.</p>
          ) : value.files.length === 0 ? (
            <p className="text-sm text-muted-foreground">No files changed in this turn.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {value.files.map((file) => (
                <FileBlock key={file.path} file={file} hostId={value.hostId} />
              ))}
            </ul>
          )}
          {value.more > 0 ? <p className="mt-2 text-xs text-muted-foreground">{`and ${value.more} more ${value.more === 1 ? "file" : "files"}`}</p> : null}
        </section>
      )}

      <section aria-label="Your answer" className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
        {composer ? null : (
          <p role="status" className="text-xs text-muted-foreground">
            Open the thread to answer
          </p>
        )}
        <Button className="self-start" disabled={off || approved} onClick={() => send("approve", undefined, () => undefined)}>
          Approve
        </Button>
        <div className="flex flex-col gap-2">
          <label htmlFor="review-changes" className="text-xs text-muted-foreground">
            What to change
          </label>
          <textarea id="review-changes" className={FIELD} rows={3} value={changes} disabled={!composer} onChange={(event) => setChanges(event.target.value)} />
          <Button className="self-start" variant="outline" disabled={off || !canChange} onClick={() => send("changes", changes, () => setChanges(""))}>
            Request changes
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="review-own" className="text-xs text-muted-foreground">
            Your own answer
          </label>
          <textarea id="review-own" className={FIELD} rows={3} value={own} disabled={!composer} onChange={(event) => setOwn(event.target.value)} />
          <Button className="self-start" variant="outline" disabled={off || !canAnswer} onClick={() => send("own", own, () => setOwn(""))}>
            Send answer
          </Button>
        </div>
        {sent === null ? null : (
          <p role="status" className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{`Sent: ${sent}`}</p>
        )}
      </section>
    </div>
  );
}
