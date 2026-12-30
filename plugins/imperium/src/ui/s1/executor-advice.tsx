import { createContext, useContext } from "react";
import { canReport, executorProviderName } from "../kit/executor-model.tsx";
import { rosterT } from "../roster/text.ts";
import { catalogueText } from "../refusal-text.ts";
import { s1T } from "./text.ts";

export type ExecutorTarget = { kind: "agent"; profileId: string } | { kind: "launch" } | { kind: "agents" };
export const ExecutorLink = createContext<((target: ExecutorTarget) => void) | null>(null);

export function executorAdvice(provider: unknown): string {
  if (typeof provider !== "string" || !provider) return rosterT("roster.model.unknown");
  return canReport(provider) ? rosterT("roster.model.attest", { provider: executorProviderName(provider) }) : catalogueText(s1T, "error.executor_not_attested")!;
}

export function ExecutorAdvice({ provider, profileId, tabIndex }: {
  provider?: string | undefined;
  profileId?: string | undefined;
  tabIndex?: number | undefined;
}) {
  const open = useContext(ExecutorLink);
  const target: ExecutorTarget = provider && canReport(provider)
    ? { kind: "launch" } : profileId && provider ? { kind: "agent", profileId } : { kind: "agents" };
  return <>
    <p data-part="step-note">{executorAdvice(provider)}</p>
    {open && <button type="button" tabIndex={tabIndex} onClick={() => open(target)}>
      {rosterT(target.kind === "agent" ? "roster.model.open" : `roster.model.${target.kind}`)}
    </button>}
  </>;
}
