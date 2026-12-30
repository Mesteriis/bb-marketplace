// Publication in two steps (P4-15, outcome 6). Step 1 sends no `grant`; a publication that widens rights answers with
// the whole list, which is shown as it is and signed by the owner's primary key in step 2. The screen computes nothing.
import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { AgentRevision, AgentView } from "../../core/application/view/roster-read.ts";
import { Decision } from "../kit/decision.tsx";
import type { PublishInput, RosterPort } from "../ports.ts";
import { Action, Report } from "./fields.tsx";
import { rosterCommandsOf, type Outcome } from "./roster-commands.ts";
import { grantOf, type Grant } from "./server-lists.ts";
import { Widened, type Names } from "./widened.tsx";
import type { RosterTranslator } from "./text.ts";

/** A refusal that leaves nothing to confirm: the list must be asked for again. */
const CLOSES = new Set(["grant_mismatch", "rev_conflict", "revision_not_draft", "revision_mismatch"]);

type View =
  | { readonly kind: "report" }
  | { readonly kind: "unparsed" | "stale" }
  | { readonly kind: "confirm"; readonly grant: Grant; readonly asked: boolean };

/** The list to confirm: the one step 1 answered with, or the one already sent and not settled. */
function grantShown(outcome: Outcome): { readonly grant: Grant | null; readonly asked: boolean } | undefined {
  if (outcome.kind === "refused" && outcome.refusal.code === "grant_expand_required") return { grant: grantOf(outcome.refusal.params), asked: true };
  const sent = (outcome.body as PublishInput).grant;
  if (sent === undefined || outcome.kind === "saved" || (outcome.kind === "refused" && CLOSES.has(outcome.refusal.code))) return undefined;
  return { grant: sent, asked: false };
}

/** What the panel shows for the last command of this publication. */
function viewOf(outcome: Outcome | undefined, agent: AgentView, draft: AgentRevision | undefined): View {
  const shown = outcome === undefined ? undefined : grantShown(outcome);
  if (shown === undefined) return { kind: "report" };
  const sent = outcome!.body as PublishInput;
  if (sent.expectedRev !== agent.profileRev || sent.revisionId !== draft?.id) return { kind: "stale" };
  return shown.grant === null ? { kind: "unparsed" } : { kind: "confirm", grant: shown.grant, asked: shown.asked };
}

function Confirm({ profile, t, names, grant, busy, onConfirm, onClose }: {
  readonly t: RosterTranslator;
  readonly names: Names;
  readonly profile: string;
  readonly grant: Grant;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  const unasked = useConfirmFree();
  return (
    <Decision title={t("roster.publish.title")} onClose={onClose}>
      <b>{profile}</b>
      <p>{t(unasked ? "roster.publish.leadUnasked" : "roster.publish.lead")}</p>
      <Widened t={t} names={names} entries={grant.widened} />
      <div data-part="actions">
        <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
        <Action off={busy} onClick={onConfirm}>{t(unasked ? "roster.publish.confirmUnasked" : "roster.publish.confirm")}</Action>
      </div>
    </Decision>
  );
}

/** What is said below the button; a list asked for by step 1 is not a failure. */
function Said({ t, view, outcome }: { readonly t: RosterTranslator; readonly view: View; readonly outcome: Outcome | undefined }) {
  if (view.kind === "unparsed" || view.kind === "stale") return <p role="alert">{t(`roster.publish.${view.kind}`)}</p>;
  if (view.kind === "confirm" && view.asked) return null;
  return <Report t={t} outcome={outcome} saved="roster.publish.done" />;
}

/**
 * A focus this publication lost — its window closed or its button is gone — comes back to it: to the button, else to
 * the section. A focus the owner moved elsewhere stays.
 */
function useKeptFocus(step: string, button: RefObject<HTMLDivElement | null>, section: RefObject<HTMLDivElement | null>): void {
  const seen = useRef(step);
  useLayoutEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    if (document.activeElement === document.body) (button.current?.querySelector("button") ?? section.current)?.focus();
  }, [step, button, section]);
}

export function PublishPanel({ t, port, names, agent, ready }: {
  readonly t: RosterTranslator;
  /** What the entries of the list are called; the list itself is the server's. */
  readonly names: Names;
  readonly port: RosterPort;
  readonly agent: AgentView;
  /** The roles and the models are read: without them nothing is published. */
  readonly ready: boolean;
}) {
  const commands = rosterCommandsOf(port);
  const slot = `publish:${agent.profileId}`;
  const outcome = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(slot));
  const opener = useRef<HTMLDivElement>(null);
  const draft = agent.revisions[0]?.state === "draft" ? agent.revisions[0] : undefined;
  const view = viewOf(outcome, agent, draft);
  const section = useRef<HTMLDivElement>(null);
  useKeptFocus(`${outcome?.kind}:${view.kind}:${draft?.id}`, opener, section);
  const off = outcome?.kind === "sending" || !ready;
  const send = (input: PublishInput) => commands.send(slot, input, (body, id) => port.publish(body, id));
  const close = () => {
    commands.forget(slot);
    opener.current?.querySelector("button")?.focus();
  };
  if (draft === undefined) {
    return (
      <div data-part="publish" ref={section} tabIndex={-1}>
        <p data-part="muted">{t("roster.agent.noDraft")}</p>
        <Said t={t} view={view} outcome={outcome} />
      </div>
    );
  }
  const base = { profileId: agent.profileId, revisionId: draft.id, expectedRev: agent.profileRev };
  return (
    <div data-part="publish" ref={section} tabIndex={-1}>
      <div ref={opener}><Action off={off} onClick={() => send(base)}>{t("roster.publish")}</Action></div>
      {view.kind === "confirm"
        ? <Confirm profile={agent.name + " · " + t("roster.agent.published", { revNo: draft.revNo })} t={t} names={names} grant={view.grant} busy={off} onClose={close} onConfirm={() => send({ ...base, grant: view.grant, byOwnerKey: true })} />
        : null}
      <Said t={t} view={view} outcome={outcome} />
    </div>
  );
}
