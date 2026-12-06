import { ChatBoard } from "./src/ui/chat-board.tsx";
import { useTaskboardApi } from "./src/adapters/bb/use-taskboard-api.ts";
// Makosh Taskboard — BB frontend entry.
//
// Compiled by `bb plugin build` into dist/app.js. React and
// @get-bb/plugin-sdk/app are provided by the BB app at load time. This file
// is the BB adapter: it binds RPC into a plain TaskboardApi and hands it to
// the host-agnostic page in src/ui, which never calls the host.
import { useMemo } from "react";
import { definePluginApp, useBbNavigate, useRpc, type PluginMessageDirectiveProps, type PluginNavPanelProps, type PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server.ts";
import type { Notify } from "./src/ui/api.ts";
import { TaskboardPage } from "./src/ui/taskboard-page.tsx";
import { WRITE_APPROVAL_RENDERER } from "./src/core/write-approval.ts";
import { WriteApproval } from "./src/ui/write-approval.tsx";

function TaskboardPanel(_props: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();

  const notify: Notify = useMemo(() => (kind, message) => {
    if (kind === "error") toast.error(message);
    else if (kind === "success") toast.success(message);
    else toast.info(message);
  }, []);

  const api = useTaskboardApi(rpc);

  return <TaskboardPage api={api} notify={notify} openThread={(threadId) => navigate.toThread(threadId)} />;
}

function TaskboardDirective({ attributes }: PluginMessageDirectiveProps) {
  const api = useTaskboardApi(useRpc<typeof rpcContract>());
  return attributes.board ? <ChatBoard key={attributes.board} boardId={attributes.board} api={api} /> : <p>Доска не указана.</p>;
}

function PendingWriteApproval({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  return <WriteApproval key={interaction.id} payload={interaction.payload} submit={submit} cancel={cancel} />;
}

export default definePluginApp((app) => {
  app.slots.pendingInteraction({ id: WRITE_APPROVAL_RENDERER, component: PendingWriteApproval });
  app.slots.messageDirective({ id: "taskboard", component: TaskboardDirective });
  app.slots.navPanel({
    id: "taskboard",
    title: "Taskboard",
    icon: "LayoutGrid",
    path: "taskboard",
    component: TaskboardPanel,
  });
});
