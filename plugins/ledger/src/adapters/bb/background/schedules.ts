// The plugin's schedules registered through one door: every run is measured under «фон: имя» (`diagnostics.timings`).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Measure } from "../diagnostics/measure.ts";

export function timedSchedules(bb: BbPluginApi, measure: Pick<Measure, "run">): BbPluginApi {
  const schedule: BbPluginApi["background"]["schedule"] = (name, cron, job, ...rest) =>
    bb.background.schedule(name, cron, (...args) => measure.run(`фон: ${name}`, () => job(...args)), ...rest);
  return { ...bb, background: { ...bb.background, schedule } };
}
