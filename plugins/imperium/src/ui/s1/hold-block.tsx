// The block «Удержание» (P4-14 (9)): what is held, and the release when the node is admitted and the owner's operations
// are open. The state shown is only what the last read says.
import { useRef, useState } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { ProjectsPort, RosterPort, S1Port, SafetyPort } from "../ports.ts";
import { HeldList } from "./held-list.tsx";
import { barrierKey, holdOf, releaseBarrier } from "./hold-state.ts";
import { ReleaseWindow } from "./release-window.tsx";
import type { SafetyCommands, SafetyState } from "./safety-commands.ts";
import { SafetyReport } from "./safety-report.tsx";
import type { S1Translator } from "./text.ts";

const SLOT = "release";

export function HoldBlock({ t, port, safety, roster, projects, commands, settled, diagnostics }: {
  readonly t: S1Translator;
  readonly port: S1Port;
  readonly safety: SafetyPort;
  /** The models of the agents are one of the conditions of the launch. */
  readonly roster: Pick<RosterPort, "agents">;
  /** Names the projects the launch allows; absent: they are shown by id only. */
  readonly projects: Pick<ProjectsPort, "list"> | undefined;
  readonly commands: SafetyCommands;
  readonly settled: SafetyState;
  readonly diagnostics: unknown;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const unasked = useConfirmFree();
  const hold = holdOf(diagnostics);
  if (hold === null) return null;
  if (hold === "unread") {
    return (
      <section data-part="hold" aria-label={t("s1.hold.title")}>
        <strong>{t("s1.hold.title")}</strong>
        <p role="alert">{t("s1.hold.unread")}</p>
        <p>{t("s1.hold.unreadBlocks")}</p>
        <SafetyReport t={t} outcome={settled.outcomes.get(SLOT)} />
      </section>
    );
  }
  const barrier = releaseBarrier(diagnostics);
  const off = settled.outcomes.get(SLOT)?.kind === "sending";
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <section data-part="hold" aria-label={t("s1.hold.title")}>
      <strong>{t("s1.hold.title")}</strong>
      <HeldList t={t} hold={hold} />
      {barrier === null
        // Without rituals an empty list releases itself, and a list that waits is continued on the board (D1186).
        ? unasked ? null : <button ref={opener} type="button" aria-disabled={off} onClick={() => { if (!off) setOpen(true); }}>{t("s1.hold.release")}</button>
        : <p role="status">{t(barrierKey(barrier, unasked))}</p>}
      <SafetyReport t={t} outcome={settled.outcomes.get(SLOT)} />
      {open && barrier === null ? (
        <ReleaseWindow t={t} port={port} roster={roster} projects={projects} onClose={close} onRelease={(input) => {
          commands.send(SLOT, input, (id) => safety.release(input, id));
          close();
        }} />
      ) : null}
    </section>
  );
}
