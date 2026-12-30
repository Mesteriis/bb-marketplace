// The protective part of the header — its reads, the commands on their way and the freeze — and the block of the hold,
// which stands in the section «Диагностика».
import { useSyncExternalStore } from "react";
import type { LaunchFreeze, ProjectsPort, RosterPort, S1Port, SafetyPort } from "../ports.ts";
import { FocusKeeper } from "../shell/focus-keeper.tsx";
import { useRead } from "../state/use-read.ts";
import { FreezeActions } from "./freeze-action.tsx";
import { HoldBlock } from "./hold-block.tsx";
import { safetyCommandsOf, type SafetyState } from "./safety-commands.ts";
import { s1T, type S1Translator } from "./text.ts";

const IDLE: SafetyState = { outcomes: new Map(), answered: 0 };
const nothing = () => () => undefined;
const idle = () => IDLE;

export function useSafety(safety: SafetyPort | undefined) {
  const commands = safety === undefined ? undefined : safetyCommandsOf(safety);
  const settled = useSyncExternalStore(commands?.subscribe ?? nothing, commands?.state ?? idle);
  return { commands, settled };
}

/** Свободная кампания не отменяет заморозку узла, проекта или другой кампании. */
export function useCampaigns(safety: SafetyPort | undefined, projectId: string | null, key: string) {
  const read = useRead(safety === undefined || projectId === null ? undefined : () => safety.campaigns(projectId), `${key}:${projectId}`, projectId ?? "");
  const list: readonly LaunchFreeze[] = read.data ?? [];
  return { list, failed: read.failed, frozen: list.some((one) => one.frozen) };
}

/** The block «Удержание» on its own, for the section that reads the diagnostics itself. */
export function HoldSection({ port, safety, roster, projects, diagnostics, t = s1T }: {
  readonly port: S1Port;
  readonly safety: SafetyPort;
  readonly roster: Pick<RosterPort, "agents">;
  /** Pass the panel's projects port: without it the window names no project. */
  readonly projects?: Pick<ProjectsPort, "list"> | undefined;
  /** The value of `view.diagnostics` as it came. */
  readonly diagnostics: unknown;
  readonly t?: S1Translator;
}) {
  const { commands, settled } = useSafety(safety);
  return <HoldBlock t={t} port={port} safety={safety} roster={roster} projects={projects} commands={commands!} settled={settled} diagnostics={diagnostics} />;
}

export function SafetySlice({ t, safety, protect, campaigns }: {
  readonly t: S1Translator;
  readonly safety: SafetyPort;
  readonly protect: ReturnType<typeof useSafety>;
  readonly campaigns: ReturnType<typeof useCampaigns>;
}) {
  const { commands, settled } = protect;
  return (
    <>
      {campaigns.failed ? <span role="alert">{t("s1.freeze.unread")}</span> : null}
      <FocusKeeper to={'[data-part="verdict"]'}>
        <FreezeActions t={t} port={safety} commands={commands!} settled={settled} campaigns={campaigns.list} />
      </FocusKeeper>
    </>
  );
}
