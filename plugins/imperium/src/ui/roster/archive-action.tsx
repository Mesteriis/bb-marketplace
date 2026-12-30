import { useSyncExternalStore } from "react";
import type { AgentView } from "../../core/application/view/roster-read.ts";
import type { RosterPort } from "../ports.ts";
import { Action, Report } from "./fields.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import type { RosterTranslator } from "./text.ts";

type ArchiveInput = Parameters<RosterPort["setArchived"]>[0];

export function ArchiveAction({ agent, port, t, failed }: {
  readonly agent: AgentView;
  readonly port: RosterPort;
  readonly t: RosterTranslator;
  readonly failed: boolean;
}) {
  const { profileId, profileRev, archived } = agent;
  const commands = rosterCommandsOf(port);
  const slot = `archive:${profileId}`;
  const outcome = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(slot));
  const refreshing = outcome?.kind === "saved" && (outcome.body as ArchiveInput).expectedRev === profileRev;
  const submit = () => commands.send(slot, { profileId, expectedRev: profileRev, archived: !archived }, port.setArchived);
  return (
    <div data-part="archive-action">
      <Action off={failed || refreshing || outcome?.kind === "sending"} onClick={submit}>
        {t(archived ? "roster.agent.restore" : "roster.agent.archive")}
      </Action>
      <Report t={t} outcome={outcome} />
    </div>
  );
}
