import { createHeaderSlot, HeaderSlot } from "./src/ui/pipeline/header-slot.tsx";
import { Wings } from "./src/ui/pipeline/wings.tsx";
import { useEffect } from "react";
import { pipelinePort } from "./src/ui/rpc/pipeline-port.ts";
// Империум — клиентский вход BB.
//
// Компилируется `bb plugin build` в dist/app.js. Корневой компонент живёт в
// src/ui и хост не вызывает.
import {
  definePluginApp, experimental_saveFile, experimental_useSidebarThreads, useBbNavigate, useComposer, useRealtime, useRealtimeConnectionState, useRpc, type PluginComposerApi, type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useAttemptActivity } from "./src/ui/shell/attempt-activity.tsx";
import { ChatTask, type ChatDraft } from "./src/ui/composer/chat-task.tsx";
import { heldDesk } from "./src/ui/composer/held-desk.ts";
import { BackupStartupGate } from "./src/ui/owner/backup-startup.tsx";
import { backupStartupPort } from "./src/ui/rpc/backup-port.ts";
import { createOwnerDesk } from "./src/ui/owner/desk.ts";
import type { RightPaneMode } from "./src/ui/ports.ts";
import type { UseExecutorThread } from "./src/ui/right-pane/ports.ts";
import { AttentionTabRoot, EventsTabRoot, ImperiumHeaderRoot, ImperiumRoot, TaskTabRoot } from "./src/ui/root.tsx";
import { boardActionsPort } from "./src/ui/rpc/board-actions-port.ts";
import { boardPort, createBoardShared } from "./src/ui/rpc/board-port.ts";
import { campaignPort } from "./src/ui/rpc/campaign-port.ts";
import { commandChanged } from "./src/ui/rpc/changed.ts";
import { panelCommands } from "./src/ui/rpc/commands.ts";
import { ownerPorts } from "./src/ui/rpc/owner-ports.ts";
import { projectsPort } from "./src/ui/rpc/projects-port.ts";
import { watchReads } from "./src/ui/rpc/read-watch.ts";
import { rightPanePort } from "./src/ui/rpc/right-pane.ts";
import { createSharedRpc } from "./src/ui/rpc/shared-rpc.ts";
import { slicePorts } from "./src/ui/rpc/slice-ports.ts";
import { stepPort } from "./src/ui/rpc/step-port.ts";
import { ExecutorLink, type ExecutorTarget } from "./src/ui/s1/executor-advice.tsx";
import { createQuickMemory, type TaskRef } from "./src/ui/s1/quick-start.ts";
import { OpenAgentPlugins } from "./src/ui/roster/role-resources.tsx";
import { appStore } from "./src/ui/shell/app-store.ts";
import { browserVisibility } from "./src/ui/shell/visibility.ts";
import { createOutcomeWatch } from "./src/ui/state/outcome-watch.ts";
import { createRefresh } from "./src/ui/state/refresh.ts";

/**
 * Right tabs of the panel; the overview is a section of «Требуют решения», not a tab. BB shows a tab by its icon alone, so
 * each has its own out of BB's set; the title is its name and tooltip (D1119).
 */
const RIGHT_TABS = [
  { id: "imperium-task", title: "Задача", icon: "ListTodo", component: TaskTabRoot },
  { id: "imperium-attention", title: "Требуют решения", icon: "MessageQuestion", component: AttentionTabRoot },
  { id: "imperium-events", title: "События", icon: "Clock", component: EventsTabRoot },
] as const;

/**
 * BB's side of an executor's thread (T1553): the button opens it beside the panel; «waits» is BB's own «the agent is
 * blocked on the user» of the thread list.
 */
const useExecutorThread: UseExecutorThread = (threadId) => {
  const navigate = useBbNavigate();
  const { threads } = experimental_useSidebarThreads();
  return {
    waits: threads.some((thread) => thread.id === threadId && thread.hasPendingInteraction),
    open: () => navigate.toThread(threadId, { split: true }),
  };
};

/** T1554: the popup of «+» in the chat input, by this id. */
const CHAT_TASK = "imperium-task";
const CHAT_TASK_TITLE = "Задача Империума";

/** What the window of the task takes from BB's chat input; nothing is sent from it. */
const chatDraftOf = (composer: PluginComposerApi): ChatDraft => ({
  key: composer.key,
  text: composer.text,
  projectId: composer.scope.projectId,
  attachments: composer.attachmentCount,
  clear: (taken) => composer.replace((current) => (current.text === taken ? { text: "", mentions: [] } : current)),
});

function AgentPluginsButton({ label }: { label: string }) {
  const navigate = useBbNavigate();
  return <button type="button" onClick={() => navigate.toPluginPanel("agent-plugins")}>{label}</button>;
}

export default definePluginApp((app) => {
  // `host` only once every tab is registered; a refused registration leaves `setup` with its error (ADR-0004 §3.2а).
  let rightMode: RightPaneMode = "limited";
  const projectsInHost = typeof app.slots.experimental_tab === "function";
  const header = projectsInHost ? createHeaderSlot() : null;
  // The ports live as long as the plugin: BB mounts the header, the body and each right tab as separate trees (D774),
  // and they share the ports; later cards add their substitutions here.
  const shared = createSharedRpc();
  // Every read of the panel is counted: «Обновить» shows whether they run and whether one failed (D1113).
  const reads = watchReads(shared.rpc);
  const { rpc } = reads;
  const board = createBoardShared();
  const commands = panelCommands(rpc, undefined, board.nameOf);
  const changed = commandChanged(appStore, board);
  const owner = ownerPorts(rpc, async (fileName, content) => {
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    return await experimental_saveFile({ fileName, blob }) === "started";
  });
  const startupBackup = backupStartupPort(rpc);
  const rightPort = rightPanePort(rpc);
  const refresh = createRefresh(changed, reads);
  // The board read says which attempts are still on their way; the window reads again until they settle (D1136).
  const outcomes = createOutcomeWatch(refresh.quiet, browserVisibility(), reads);
  let live = false;
  const unfinished = () => live;
  board.onView((view) => {
    live = view.tasks.some(({ attempt }) => attempt && (attempt.inFlight || ["running", "awaiting_input", "dispatching"].includes(attempt.executionState)));
    outcomes.see(view.tasks);
  });
  // One for the windows of the board and of the chats: a repeat after a lost answer is the same command in any of them.
  const memory = createQuickMemory();
  const data = {
    board: { ...boardPort(rpc, board), late: outcomes.late },
    actions: boardActionsPort(rpc, commands, board, changed, memory),
    projects: projectsPort(rpc, commands, board, changed),
    campaign: campaignPort(commands, changed),
    steps: stepPort(rpc, commands, board, changed),
    refresh,
  };
  const pipeline = pipelinePort(rpc, commands, board.named);
  const slice = slicePorts(rpc, commands, changed, board.named);
  // The chat signs at its own desk: the panel may be closed, and its session is not the popup's to end.
  const chatDesk = createOwnerDesk();
  const chatPorts = boardActionsPort(rpc, panelCommands(rpc, chatDesk, board.nameOf), board, changed, memory).quick!;
  const chat = { ports: chatPorts, owner, desk: chatDesk, hold: heldDesk(chatDesk, owner.session) };
  function ImperiumChatTask() {
    shared.use(useRpc());
    const composer = useComposer();
    const navigate = useBbNavigate();
    const openTask = ({ projectId, taskId }: TaskRef) => {
      // Project first: choosing another one takes the chosen task off (D1036).
      appStore.selectProject(projectId);
      appStore.selectTask(taskId);
      navigate.toPluginPanel("imperium");
      composer.experimental_closePopup();
    };
    const openSettings = (target: ExecutorTarget) => {
      if (target.kind !== "launch") return;
      appStore.askLaunchSettings();
      navigate.toPluginPanel("imperium");
    };
    return <ExecutorLink.Provider value={openSettings}>
      <ChatTask source={chat} chat={chatDraftOf(composer)} onClose={() => void composer.experimental_closePopup()} onOpenTask={openTask} />
    </ExecutorLink.Provider>;
  }
  function ImperiumPanel(_props: PluginNavPanelProps) {
    shared.use(useRpc());
    const connection = useRealtimeConnectionState();
    const signal = useAttemptActivity(connection, changed, unfinished);
    useRealtime("pipeline-changed", pipeline.signal);
    useRealtime("backup-restored", () => { pipeline.restored(); changed(); });
    useEffect(() => { if (connection === "connected") pipeline.signal(); }, [connection]);
    useRealtime("attempt-activity", signal);
    return <BackupStartupGate port={startupBackup}><HeaderSlot.Provider value={header}>
      <OpenAgentPlugins.Provider value={AgentPluginsButton}>
        <ImperiumRoot pipeline={pipeline} rightMode={rightMode} projectsInHost={projectsInHost} owner={owner} data={data}
          slice={slice} rightPort={rightPort} useThread={useExecutorThread} />
      </OpenAgentPlugins.Provider>
    </HeaderSlot.Provider></BackupStartupGate>;
  }
  function ImperiumPanelHeader(_props: PluginNavPanelProps) {
    shared.use(useRpc());
    return header ? <ImperiumHeaderRoot header={header} /> : <ImperiumHeaderRoot />;
  }
  /** A right tab BB mounts on its own, over the same port. */
  const overPanelPort = (Tab: (typeof RIGHT_TABS)[number]["component"]) =>
    function ImperiumRightTab() {
      shared.use(useRpc());
      return <Tab port={rightPort} steps={data.steps} useThread={useExecutorThread} />;
    };
  app.experimental_icons?.register({ name: "imperium-wings", component: Wings });
  const panel = { title: "Империум", icon: "imperium-wings", path: "imperium", component: ImperiumPanel, headerContent: ImperiumPanelHeader } as const;
  const panelId = "imperium";
  app.slots.navPanel({ ...panel, id: panelId });
  app.composer?.customize({
    id: CHAT_TASK,
    scopes: ["thread", "new-thread"],
    plusMenu: [{ id: CHAT_TASK, label: CHAT_TASK_TITLE, icon: "Crown", run: ({ composer }) => void composer.experimental_openPopup(CHAT_TASK) }],
    experimental_popups: [{ id: CHAT_TASK, label: CHAT_TASK_TITLE, component: ImperiumChatTask }],
  });
  if (typeof app.slots.experimental_tab !== "function") return;
  for (const tab of RIGHT_TABS) {
    app.slots.experimental_tab({ ...tab, tooltip: tab.title, component: overPanelPort(tab.component), context: { kind: "nav-panel", panelId }, availability: "action" });
  }
  rightMode = "host";
});
