// STUB: what the BB host gives a plugin page. Bundled by build.sh into
// runtime.js, which index.html loads before the plugin's own bundle.
//   real:    React, the plugin's own components, hooks and CSS
//   stubbed: the Plugin SDK (`useRpc`, `useRealtime`, ...), the host's icon set,
//            and the shared libraries the host injects as `__bbPluginRuntime`
import "./freeze-clock.mjs"; // first: the clock is frozen before the libraries below evaluate
import * as React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as jsx from "react/jsx-runtime";
import * as popover from "@radix-ui/react-popover";
import * as sonner from "sonner";
import * as cva from "class-variance-authority";
import * as clsx from "clsx";
import * as twm from "tailwind-merge";
import { STATES, latestFor } from "./states.mjs";

const h = React.createElement;
const clone = (value) => JSON.parse(JSON.stringify(value));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// STUB: the host's icon set; only the glyphs the popover shows are drawn.
const ICONS = { Minus: "M5 12h14", Plus: "M5 12h14M12 5v14", ChevronRight: "m9 18 6-6-6-6", ChevronDown: "m6 9 6 6 6-6", ChevronUp: "m18 15-6-6-6 6", Clock: "M12 6v6l4 2", History: "M12 6v6l4 2" };
function Icon({ name, className }) {
  return h("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", className, "data-icon": name }, h("path", { d: ICONS[name] ?? "M4 4h16v16H4z" }));
}

/** The RPC stub: `limitStatus` answers from the state; every other call resolves with that status. */
function makeRpc(state) {
  let current = clone(state.status);
  return {
    call: async (method, input) => {
      await wait(40);
      const rejection = state.rejects?.[method];
      if (rejection !== undefined) throw new Error(rejection);
      // `overview` has its own shape: the popover reads `episodes` from it.
      if (method === "overview") return { episodes: [], running: {}, allowKill: false };
      if (method === "prioritySet") {
        const target = current.families?.find((item) => item.threadId === input.threadId);
        if (target) target.priority = input.priority;
      }
      return clone(current);
    },
  };
}

let rpc = makeRpc({ status: STATES.empty.status });
const sdk = {
  definePluginApp: (f) => f,
  experimental_Icon: Icon,
  useRpc: () => rpc,
  useRealtime: () => {},
  useRealtimeConnectionState: () => "connected",
  useBbNavigate: () => ({ toThread() {}, toPluginPanel() {} }),
};
globalThis.__bbPluginRuntime = {
  react: React, reactDom: ReactDOM, jsxRuntime: jsx, radixPopover: popover, sonner,
  classVarianceAuthority: cva, clsx, tailwindMerge: twm, pluginSdkApp: sdk,
};

/** Mounts the harness for `name`; a state with `click` presses that priority segment once, one with `editLimit` opens the limit field, one with `openWaiting` unfolds the waiting list. */
globalThis.__standStart = (root, Harness, name) => {
  const state = STATES[name];
  if (state === undefined) throw new Error(`unknown stand state "${name}"; known: ${Object.keys(STATES).join(", ")}`);
  rpc = makeRpc(state);
  const status = { latest: latestFor(state), open: null, recent: [], cpuThreshold: 80, sampleIntervalSeconds: 30, monitor: null };
  createRoot(root).render(h(Harness, { status, closed() {} }));
  if (state.click !== undefined) {
    setTimeout(() => {
      const segment = [...document.querySelectorAll('[role="group"][aria-label^="Priority of"] button')].find((button) => button.textContent === state.click);
      segment?.click();
    }, 400);
  }
  if (state.openWaiting === true) {
    setTimeout(() => document.querySelector('button[aria-controls="pepel-waiting-list"]')?.click(), 400);
  }
  if (state.editLimit === true) {
    setTimeout(() => document.querySelector('button[aria-label^="Set the limit"]')?.click(), 400);
  }
};
