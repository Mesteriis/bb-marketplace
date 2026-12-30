import { builtin } from "../i18n/ru/pipeline.ts";
import { nameOf, rosterT } from "../roster/text.ts";
import type { BuiltinGap, PipelineCatalog } from "./port.ts";

function BuiltinNotice({ gap, pipelineId }: { gap: BuiltinGap; pipelineId: string }) {
  const names = gap.missing.map((value) => gap.reason === "rights_outside_template"
    ? nameOf(rosterT, "right", value)
    : value.charAt(0).toUpperCase() + value.slice(1));
  return (
    <p role="status">
      <b>{builtin.title(builtin.names[pipelineId] ?? pipelineId)}</b>{" "}{builtin[gap.reason]}
      {names.length > 0 && " — " + names.join(", ")}
    </p>
  );
}

export function BuiltinNotices({ builtin: legacy, gaps }: { builtin?: BuiltinGap | null; gaps?: PipelineCatalog["builtinGaps"] }) {
  if (gaps?.length) return <>{gaps.map((gap) => <BuiltinNotice key={gap.pipelineId} gap={gap} pipelineId={gap.pipelineId} />)}</>;
  return legacy ? <BuiltinNotice gap={legacy} pipelineId="development" /> : null;
}
