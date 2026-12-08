import {
  experimental_useAppPanel,
  useRealtime,
  type ExperimentalPanelController,
  type ExperimentalThreadHeaderRowProps,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";

export function registerGoalOpenListener(
  app: PluginAppBuilder,
  openGoalPanel: (panel: ExperimentalPanelController) => void,
) {
  function OpenGoalPanelOnRequest({
    threadId,
  }: ExperimentalThreadHeaderRowProps) {
    const panel = experimental_useAppPanel();
    useRealtime("goal-open", (requestedThread) => {
      if (requestedThread === threadId) openGoalPanel(panel);
    });
    return null;
  }
  app.slots.experimental_threadHeaderRow({
    id: "goal-open",
    component: OpenGoalPanelOnRequest,
  });
}
