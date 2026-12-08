import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PARTS } from "../../core/settings";

export function defineSettings(bb: BbPluginApi) {
  bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Quiet composer",
      description: "Master switch for the whole input restyle.",
      default: true,
    },
    speed: {
      type: "boolean",
      label: "Answer speed",
      description: "Tokens per second of the model's answer, in the bottom line under the input. Works with the restyle off.",
      default: true,
    },
    ...Object.fromEntries(
      Object.entries(PARTS).map(([key, part]) => [key, { type: "boolean" as const, label: part.label, description: part.description, default: true }]),
    ),
  });
}
