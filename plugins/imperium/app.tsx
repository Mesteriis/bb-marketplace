// Империум — клиентский вход BB.
//
// Компилируется `bb plugin build` в dist/app.js. Корневой компонент живёт в
// src/ui и хост не вызывает.
import { definePluginApp, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { ImperiumRoot } from "./src/ui/root.tsx";

function ImperiumPanel(_props: PluginNavPanelProps) {
  return <ImperiumRoot />;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "imperium",
    title: "Империум",
    icon: "Crown",
    path: "imperium",
    component: ImperiumPanel,
  });
});
