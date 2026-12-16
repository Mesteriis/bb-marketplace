import type { BbPluginApi } from "@get-bb/plugin-sdk";

export function createPlugin() {
  return (_bb: BbPluginApi): void => {};
}

export default createPlugin();
