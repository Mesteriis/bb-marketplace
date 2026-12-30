import { recordMapRefresh } from "./project-map-refresh.ts";
import { activeIntroductionPlan, type IntroductionRecord } from "./introduction.ts";
import { recordProjectMap, type ReadIntroductionReports } from "../../storage/project-map.ts";

/** Подключается к приёму знакомства вместе с хранилищем принятых отчётов. */
export function projectMapRecorder(readIntroductionReports: ReadIntroductionReports): IntroductionRecord {
  return (tx, input) => {
    if (!input.options.map) return;
    if (input.options.refresh) return recordMapRefresh(tx, input);
    const layout = activeIntroductionPlan(tx, input.runId);
    if (layout === undefined || layout.round !== input.planRound) throw new Error("introduction_map_plan_missing");
    const parts = layout.plan.cards.map(({ key, title, paths }) => {
      if (paths === undefined) throw new Error("introduction_map_plan_invalid");
      return { key, title, paths };
    });
    recordProjectMap(tx, { ...input, parts, excluded: layout.plan.excluded ?? [], readIntroductionReports });
  };
}
