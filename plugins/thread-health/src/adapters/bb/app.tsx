// BB app entry: a banner above the thread composer for an overloaded thread
// and a «Здоровье треда» section in the thread's Info tab. The components in
// src/ui take data and callbacks; this file reads the plugin's RPC and wires
// the actions.
import { useEffect, useRef } from "react";
import {
  definePluginApp,
  experimental_InfoSection as HostInfoSection,
  experimental_THREAD_INFO_SECTION_GROUPS as INFO_GROUPS,
  experimental_useAppPanel as useAppPanel,
  experimental_usePanelTabs as usePanelTabs,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useComposer,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { HealthBanner } from "../../ui/health-banner.tsx";
import { HealthSection } from "../../ui/health-section.tsx";
import { rpcContract } from "./rpc-contract.ts";

/** While the new agent copies files the server stays quiet: a poll notices the deadline. */
const COPY_POLL_MS = 30_000;

/** The thread's health, and the three writes with their shared busy flag and error. */
function useHealth(threadId: string | null) {
  const query = useRpcQuery({
    contract: rpcContract,
    method: "health.get",
    input: { threadId: threadId ?? "-" },
    enabled: threadId !== null,
  });
  const start = useRpcMutation({ contract: rpcContract, method: "transfer.start" });
  const archive = useRpcMutation({ contract: rpcContract, method: "transfer.archive" });
  const dismiss = useRpcMutation({ contract: rpcContract, method: "health.dismiss" });

  const refetch = useRef(query.refetch);
  refetch.current = query.refetch;
  const waitingCopy = query.data?.transfer?.step === "waiting-copy";
  useEffect(() => {
    if (!waitingCopy) return;
    const timer = setInterval(() => void refetch.current(), COPY_POLL_MS);
    return () => clearInterval(timer);
  }, [waitingCopy]);

  // A refusal lands in the mutation's `error`; the rejection itself needs no second report.
  const settle = (request: Promise<unknown>) => void request.then(() => refetch.current(), () => refetch.current());
  const resetErrors = () => {
    start.reset();
    archive.reset();
    dismiss.reset();
  };
  const run = (mutate: (input: { threadId: string }) => Promise<unknown>) => {
    if (threadId === null) return;
    resetErrors();
    settle(mutate({ threadId }));
  };

  return {
    health: query.error === null ? (query.data ?? null) : null,
    failed: query.error !== null,
    busy: start.isPending || archive.isPending || dismiss.isPending,
    actionError: start.error?.message ?? archive.error?.message ?? dismiss.error?.message ?? null,
    transfer: () => run(start.mutate),
    archive: () => run(archive.mutate),
    dismiss: () => run(dismiss.mutate),
  };
}

/** Selects the thread's Info tab, only when the side panel already shows it. */
function useOpenInfo(): () => void {
  const panel = useAppPanel();
  const tabs = usePanelTabs();
  return () => {
    if (!tabs.open) return;
    const info = tabs.tabs.find((tab) => tab.detail.kind === "info");
    if (info !== undefined) panel.selectTab(info.key);
  };
}

function ComposerBanner() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const { health, busy, actionError, ...actions } = useHealth(threadId);
  const openInfo = useOpenInfo();
  if (health === null) return null;
  return (
    <HealthBanner
      diagnosis={health.diagnosis}
      transfer={health.transfer}
      hidden={health.bannerHidden}
      newThreadTitle={health.newThreadTitle}
      busy={busy}
      actionError={actionError}
      onTransfer={actions.transfer}
      onDismiss={actions.dismiss}
      onArchive={actions.archive}
      onOpenInfo={openInfo}
    />
  );
}

function ThreadHealthInfo({ threadId }: ExperimentalThreadInfoProps) {
  const { health, failed, busy, actionError, ...actions } = useHealth(threadId);
  return (
    <HostInfoSection label="Здоровье треда">
      {health !== null ? (
        <HealthSection
          diagnosis={health.diagnosis}
          attachments={health.attachments}
          transfer={health.transfer}
          newThreadTitle={health.newThreadTitle}
          busy={busy}
          actionError={actionError}
          onTransfer={actions.transfer}
          onArchive={actions.archive}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {failed ? "Данные о здоровье треда недоступны." : "Загрузка…"}
        </p>
      )}
    </HostInfoSection>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "thread-health",
    scopes: ["thread"],
    banners: [{ id: "overload", chrome: "card", component: ComposerBanner }],
  });
  app.slots.experimental_threadInfoSection({
    id: "health",
    group: INFO_GROUPS.related,
    component: ThreadHealthInfo,
  });
});
