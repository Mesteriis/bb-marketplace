// bb-plugin-makosh-composer — restyles BB's input area. All styling lives in
// app.css behind the root flag this overlay sets from the plugin settings.
import "./app.css";
import { useEffect } from "react";
import { definePluginApp, useSettings } from "@get-bb/plugin-sdk/app";
import { rootState } from "./src/core/settings";
import { SpeedFooterItem } from "./src/adapters/bb/speed";

const FLAG = "data-mc";
const OFF = "data-mc-off";

function ComposerStyles() {
  const { values, isLoading } = useSettings();
  const { enabled, off } = rootState(values ?? {});
  const offList = off.join(" ");

  useEffect(() => {
    // Until settings arrive nothing is applied, so a disabled layer never flashes on.
    if (isLoading || !enabled) return;
    const root = document.documentElement;
    root.setAttribute(FLAG, "on");
    root.setAttribute(OFF, offList);
    return () => [FLAG, OFF].forEach((name) => root.removeAttribute(name));
  }, [isLoading, enabled, offList]);
  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "makosh-composer-styles", component: ComposerStyles });
  // The answer speed: registered as a composer action, drawn in the bottom line.
  app.composer.customize({ id: "makosh-composer-speed", scopes: ["thread"], actions: [{ id: "speed", component: SpeedFooterItem }] });
});
