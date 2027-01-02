import { RuleDetails } from "./rule-details.tsx";
import { PassportDetails } from "./passport-details.tsx";
import { MapAutoRefresh } from "./map-auto-refresh.tsx";
import { IntroduceDialog } from "./introduce-dialog.tsx";
import type { IntroductionFlags } from "../../core/domain/introduction.ts";
// The details of a binding (D1002, T1531): the BB project, the source and the state from the row of the list; the commit
// it was made at, whole and copyable — the owner checks it against `git rev-list --max-parents=0 HEAD`; the campaigns of
// the project. Read on opening and again with every new revision of the data.
import { useEffect, useState } from "react";
import type { BindingRow, ProjectCampaign, ProjectsPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import type { ProjectsTranslator } from "./server-badge.tsx";

type Read = { readonly kind: "loading" } | { readonly kind: "failed" } | { readonly kind: "known"; readonly commit: string | null };

function useCommit(port: ProjectsPort, store: UiStore, projectId: string, bindingId: string) {
  const revision = useUiValue(store, (s) => s.revision);
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    // A throw of the port is a refusal like a rejected promise.
    new Promise<ReadonlyMap<string, string | null>>((resolve) => resolve(port.baseCommits!(projectId))).then(
      (commits) => { if (current) setRead({ kind: "known", commit: commits.get(bindingId) ?? null }); },
      () => { if (current) setRead({ kind: "failed" }); },
    );
    return () => { current = false; };
  }, [port, projectId, bindingId, revision, attempt]);
  return { read, again: () => setAttempt((n) => n + 1) };
}

function Commit({ t, commit, tabIndex }: { readonly t: ProjectsTranslator; readonly commit: string; readonly tabIndex: number }) {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  const copy = () => {
    new Promise<void>((resolve) => resolve(navigator.clipboard.writeText(commit))).then(() => setCopied("copied"), () => setCopied("failed"));
  };
  return (
    <>
      <button type="button" tabIndex={tabIndex} data-focus={`copy:${commit}`} onClick={copy}>{t("projects.details.copy")}</button>
      {copied === null ? null : <span role="status" data-part="copied">{t(copied === "copied" ? "projects.details.copied" : "projects.details.copyFailed")}</span>}
    </>
  );
}

const CAMPAIGN_STATES = ["draft", "active", "paused", "completed", "cancelled"] as const;

/** What the row of the list already knows about the binding. */
function Binding({ t, binding: { bbProjectId, repository, state, refState } }: { readonly t: ProjectsTranslator; readonly binding: BindingRow }) {
  const said = state === "unbound" ? "projects.details.state.unbound" : (`projects.details.state.${refState}` as const);
  return (
    <>
      <span data-part="bb">{t("projects.details.bb", { id: bbProjectId })}</span>
      <span data-part="source">{t("projects.details.source", { source: repository ?? t("projects.details.sourceNone") })}</span>
      <span data-part="binding-state">{t("projects.details.state", { state: t(said) })}</span>
    </>
  );
}

const lineOf = (t: ProjectsTranslator, { title, state }: ProjectCampaign): string => {
  const known = CAMPAIGN_STATES.find((one) => one === state);
  return `${title} — ${known === undefined ? t("projects.details.campaign.unknown") : t(`projects.details.campaign.${known}`)}`;
};

/** A failed read is said so: it is never «no campaigns». */
function Campaigns({ t, port, store, projectId, tabIndex }: Pick<BindingDetailsProps, "t" | "port" | "store" | "projectId" | "tabIndex">) {
  const revision = useUiValue(store, (s) => s.revision);
  const { data, failed, load } = useRead(() => port.campaigns!(projectId), `${projectId}:${revision}`, projectId);
  if (failed) {
    return (
      <>
        <span role="alert">{t("projects.details.campaignsFailed")}</span>
        <button type="button" tabIndex={tabIndex} data-focus={`campaigns:${projectId}`} onClick={load}>{t("common.retry")}</button>
      </>
    );
  }
  if (data === undefined) return <span role="status">{t("common.loading")}</span>;
  if (data.length === 0) return <span data-part="campaigns">{t("projects.details.campaignsNone")}</span>;
  return (
    <span data-part="campaigns">
      {t("projects.details.campaigns")}
      {data.map((campaign) => <span key={campaign.campaignId} data-part="campaign">{lineOf(t, campaign)}</span>)}
    </span>
  );
}

export interface BindingDetailsProps {
  readonly t: ProjectsTranslator;
  readonly port: ProjectsPort;
  readonly store: UiStore;
  readonly projectId: string;
  readonly binding: BindingRow;
  /** Of the row's buttons: reachable by Tab only on the current row. */
  readonly tabIndex: number;
  readonly local?: boolean;
}

export function BindingDetails({ t, port, store, projectId, binding, tabIndex, local }: BindingDetailsProps) {
  const { bindingId } = binding;
  const [introduce, setIntroduce] = useState<IntroductionFlags>();
  const { read, again } = useCommit(port, store, projectId, bindingId);
  return (
    <div data-part="details">
      <Binding t={t} binding={binding} />
      {read.kind === "loading" ? <span role="status">{t("common.loading")}</span> : null}
      {read.kind === "failed" ? (
        <>
          <span role="alert">{t("projects.details.failed")}</span>
          <button type="button" tabIndex={tabIndex} data-focus={`reread:${bindingId}`} onClick={again}>{t("common.retry")}</button>
        </>
      ) : null}
      {read.kind === "known" ? (
        <>
          <span data-part="commit">{t("projects.details.commit", { commit: read.commit ?? t("projects.details.none") })}</span>
          {read.commit === null ? null : <Commit key={read.commit} t={t} commit={read.commit} tabIndex={tabIndex} />}
        </>
      ) : null}
      {port.campaigns === undefined ? null : <Campaigns t={t} port={port} store={store} projectId={projectId} tabIndex={tabIndex} />}
      {port.passport && <PassportDetails key={projectId} t={t} port={port.passport} store={store} projectId={projectId} tabIndex={tabIndex}/>}
      {port.rules && <RuleDetails key={projectId} t={t} port={port.rules} store={store} projectId={projectId} tabIndex={tabIndex}/>}
      {local && port.mapSettings && binding.state === "active" && binding.refState === "ok" &&
        <MapAutoRefresh key={projectId} t={t} projectId={projectId} settings={port.mapSettings} tabIndex={tabIndex} />}
      {local && port.introduce !== undefined && binding.state === "active" && binding.refState === "ok" && (
        <>
          <button type="button" tabIndex={tabIndex} onClick={(event) => { event.currentTarget.focus(); setIntroduce({ map: true, review: false }); }}>{t("projects.introduce.reread")}</button>
          <button type="button" tabIndex={tabIndex} onClick={(event) => { event.currentTarget.focus(); setIntroduce({ map: false, review: true }); }}>{t("projects.introduce.rereview")}</button>
          {introduce && <IntroduceDialog t={t} port={port} onClose={() => setIntroduce(undefined)} onAnswer={again}
            existing={{ projectId, bindingId, bbProjectId: binding.bbProjectId, flags: introduce }} />}
        </>
      )}
    </div>
  );
}
