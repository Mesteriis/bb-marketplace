// The "Waiting for you" zone's backend: the ask_owner tool, the RPC methods the
// zone's UI calls, and the commands `bb treadchat publish | state | hide | list`.
// server.ts calls registerZone once and merges zoneCliCommands into its CLI,
// which a plugin may register only once.
import type { BbPluginApi, PluginCliCommand } from "@get-bb/plugin-sdk";
import { instructionFiles } from "@bb-plugins/instructions";
import { zoneCommands } from "./cli.js";
import { registerZoneRpc } from "./rpc.js";
import { createZone, type Zone } from "./service.js";
import { registerAskOwner } from "./tool.js";

const instructionText = instructionFiles(import.meta.url);
const zones = new WeakMap<BbPluginApi, Zone>();

function zoneOf(bb: BbPluginApi): Zone {
  let zone = zones.get(bb);
  if (zone === undefined) {
    zone = createZone(bb);
    zones.set(bb, zone);
  }
  return zone;
}

export function registerZone(bb: BbPluginApi): void {
  const zone = zoneOf(bb);
  registerAskOwner(bb, zone, instructionText.read("tools/ask_owner"));
  registerZoneRpc(bb, zone);
  void zone.prune();
}

/** The zone's `bb treadchat` subcommands, for the plugin's one CLI registration. */
export function zoneCliCommands(bb: BbPluginApi): Record<string, PluginCliCommand> {
  return zoneCommands(zoneOf(bb));
}
