// bb-plugin-makosh-composer — declares the settings the app overlay applies.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { defineSettings } from "./src/adapters/bb/settings";

export default async function plugin(bb: BbPluginApi) {
  defineSettings(bb);
  bb.log.info("loaded");
}
