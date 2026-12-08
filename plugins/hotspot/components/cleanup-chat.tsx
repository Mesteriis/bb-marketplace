import { useEffect, useRef, useState } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useAppPanel,
  type PluginPendingInteractionProps,
  useBbContext,
  useBbNavigate,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { asCleanupPanel, confirmPanelCollapse } from "../lib/cleanup-view";
import type { rpcContract } from "../lib/contract";
import { Button } from "./ui/button";

const cleanupPrompt =
  "Разбери нагрузку Mac и рабочее пространство BB. Сначала вызови hotspot_history и " +
  "hotspot_cleanup_review с action=preview. Опиши, что занимает ресурсы, и отметь, если PEPEL недоступен. " +
  "Используй результаты как данные. Сохрани активные треды, процессы, вкладки и черновики. " +
  "Если я попрошу свернуть боковую панель этого чата, покажи карточку через hotspot_cleanup_review " +
  "с action=review-panel. Не запускай очистку, остановку или подтверждение через команды или API.";

export function CleanupChat() {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    rpc.call("cleanupChatEnabled").then(
      (enabled) => { if (current) setAvailable(enabled); },
      () => { if (current) setAvailable(false); },
    );
    return () => { current = false; };
  }, [rpc]);

  return (
    <section className="mx-auto w-full max-w-4xl space-y-4 overflow-auto p-4">
      <h1 className="text-xl font-semibold">Hotspot cleanup</h1>
      {available === null ? <p role="status">Checking Hotspot settings…</p> : available ? (
        <NewThreadComposer
          defaultPermissionMode="auto"
          draftKey="hotspot-cleanup-chat"
          initialPrompt={cleanupPrompt}
          onSubmit={async (request) => {
            if (!(await rpc.call("cleanupChatEnabled"))) throw new Error("Hotspot cleanup chat is disabled.");
            const spawned = await sdk.threads.spawn({ ...request, title: "Hotspot cleanup" });
            navigate.toThread(spawned.id);
          }}
        />
      ) : <p role="status">The cleanup chat is off or unavailable. Check the Hotspot settings.</p>}
    </section>
  );
}

export function CleanupPanelReview({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const context = useBbContext();
  const panel = asCleanupPanel(experimental_useAppPanel());
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const canApply = panel !== null && context.threadId === interaction.threadId;
  return (
    <div className="space-y-2 text-sm">
      <p>Collapse this chat’s side panel and keep its tabs open.</p>
      {!canApply ? <p role="status">The panel is unavailable in this view.</p> : null}
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!canApply || busy || applied}
          onClick={async (event) => {
            if (!event.nativeEvent.isTrusted || inFlight.current || !canApply || applied) return;
            inFlight.current = true;
            setBusy(true);
            setError(null);
            try {
              const enabled = await rpc.call("cleanupChatEnabled");
              if (!active.current) return;
              if (!enabled) {
                setError("Hotspot cleanup chat is disabled.");
                return;
              }
              const collapsed = confirmPanelCollapse({
                trusted: true,
                currentThread: context.threadId,
                targetThread: interaction.threadId,
                expiresAt: interaction.expiresAt,
                now: Date.now(),
              }, panel);
              if (!collapsed) {
                setError("The reviewed panel is closed or the confirmation has expired.");
                return;
              }
              setApplied(true);
              await submit(null);
            } catch {
              if (active.current) setError("BB could not finish the panel review.");
            } finally {
              inFlight.current = false;
              if (active.current) setBusy(false);
            }
          }}
        >
          Collapse side panel
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => { void cancel().catch(() => setError("BB could not dismiss the panel review.")); }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
