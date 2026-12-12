import * as React from "react";
import { z } from "zod";
import { createRoot } from "react-dom/client";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import registration from "../../app.tsx";

const slots = {};
registration.setup({slots: {
  navPanel: value => { slots.panel = value; },
  experimental_tab: value => {
    if (value.context.kind === "nav-panel" && value.context.panelId === "ledger") slots.details = value;
  },
  settingsSection: value => { slots.settings = value; },
  experimental_appOverlay: value => { slots.overlay = value; },
  experimental_threadHeaderRow: value => { slots.threadHeader = value; },
}});
window.ledgerSlots = {
  sidebar: typeof slots.panel.experimental_sidebar === "function",
  details: typeof slots.details?.component === "function",
  settings: typeof slots.settings?.component === "function",
  threadHeader: typeof slots.threadHeader?.component === "function",
};
const roots = Object.fromEntries(["overlay", "header", "left", "body", "right"].map(id =>
  [id, createRoot(document.getElementById(id))]));
let detailsOpen = false;
const navToggle = document.getElementById("toggle-nav");
const sidebar = document.getElementById("left");
function setSidebar(open) {
  sidebar.classList.toggle("open", open);
  navToggle.setAttribute("aria-expanded", String(open));
}
navToggle.onclick = () => setSidebar(!sidebar.classList.contains("open"));
document.getElementById("toggle-details").onclick = () => {
  detailsOpen = !detailsOpen;
  render();
};
const navigate = path => {
  setSidebar(false);
  history.pushState(null, "", path);
  render();
};
const rpc = { async call(method, input) {
  if (!z.json().safeParse(input).success) {
    throw new experimental_PluginRpcCallError({ code: "invalid", message: "RPC payload must be JSON" });
  }
  const response = await fetch("/rpc", { method:"POST", body:JSON.stringify({ method, input }) });
  const result = await response.json();
  if (!result.ok) throw new experimental_PluginRpcCallError(result.error);
  return result.value;
} };
// BB's realtime, driven by a scenario: `window.ledgerRealtime.emit(channel, payload)` and `.connection(state)`.
const realtime = { handlers: new Map(), state: "connected", watchers: new Set() };
window.ledgerRealtime = {
  emit(channel, payload) { for (const handler of realtime.handlers.get(channel) ?? []) handler(payload); },
  connection(state) { realtime.state = state; for (const watcher of realtime.watchers) watcher(); },
};
globalThis.__bbPluginRuntime = {
  react: React,
  pluginSdkApp: {
    experimental_usePluginId: () => "makosh-ledger",
    useRpc: () => rpc,
    useRealtime: (channel, handler) => {
      const latest = React.useRef(handler);
      latest.current = handler;
      React.useEffect(() => {
        const heard = payload => latest.current(payload);
        const handlers = realtime.handlers.get(channel) ?? new Set();
        realtime.handlers.set(channel, handlers.add(heard));
        return () => { handlers.delete(heard); };
      }, [channel]);
    },
    useRealtimeConnectionState: () => React.useSyncExternalStore(watcher => {
      realtime.watchers.add(watcher);
      return () => { realtime.watchers.delete(watcher); };
    }, () => realtime.state),
    experimental_Icon: ({ name, ...props }) => <span {...props} data-icon={name} />,
    useBbNavigate: () => ({ toPluginPanel: (path, opts) => navigate(
      "/plugins/makosh-ledger/" + path + (opts?.subPath ? "/" + opts.subPath : "")),
      // External pages are recorded, not opened: a test reads them from `window.__bbOpened`.
      openUrl: url => { (globalThis.__bbOpened ??= []).push(url); return true; } }),
    UrlLink: ({href, ...props}) => <a {...props} href={href} onClick={event => {
      event.preventDefault();
      navigate(href);
    }} />,
  },
};
function render() {
  const settings = location.pathname === "/settings/plugins/makosh-ledger";
  const props = { subPath: location.pathname.split("/").slice(4).join("/") };
  const Panel = slots.panel.component;
  const Sidebar = slots.panel.experimental_sidebar;
  const Header = slots.panel.headerContent;
  const Details = slots.details?.component;
  const Settings = slots.settings?.component;
  roots.body.render(settings ? Settings && <><h1>{slots.settings.title}</h1><Settings /></> : <Panel {...props} />);
  roots.header.render(!settings && Header && <Header {...props} />);
  roots.left.render(!settings && Sidebar && <Sidebar {...props} />);
  navToggle.hidden = settings;
  document.getElementById("toggle-details").hidden = settings || !Details;
  roots.right.render(!settings && detailsOpen && Details && <Details {...props} />);
}
window.addEventListener("popstate", render);
const Overlay = slots.overlay?.component;
if (Overlay) roots.overlay.render(<Overlay />);
render();
