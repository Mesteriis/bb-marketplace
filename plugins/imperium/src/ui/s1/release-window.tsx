// The window of «Снять удержание» (P4-14 (9)(в)): the conditions of the launch are read again when it opens, the risk is
// acknowledged by hand, and the owner signs the start and the fingerprint shown here.
import { useEffect, useRef, useState } from "react";
import type { AgentView } from "../../core/application/view/roster-read.ts";
import { diagT } from "../diagnostics/text.ts";
import { DialogFrame } from "../board/dialog.tsx";
import type { ProjectsPort, RosterPort, S1Port, TeamView } from "../ports.ts";
import { HeldList } from "./held-list.tsx";
import { releaseBlocks, type HostRecord, type ReleaseState } from "./hold-state.ts";
import { MODES } from "./launch-values.ts";
import { conditionsOf, projectNames, type Conditions } from "./release-conditions.ts";
import type { S1Translator } from "./text.ts";

const MODE = { "accept-edits": "s1.mode.acceptEdits", auto: "s1.mode.auto", full: "s1.mode.full" } as const;
const BLOCKED = { held: "s1.release.heldBlocks", corrupt: "s1.release.corruptBlocks", unexplained: "s1.release.unexplained" } as const;

type Names = ReadonlyMap<string, string>;
type Read = { readonly kind: "loading" | "failed" } | ({ readonly kind: "ready"; readonly names: Names } & Conditions);

/** Read when the window opens and on «Повторить»: what is signed is what is shown in it. */
function useConditions(port: S1Port, roster: Pick<RosterPort, "agents">, projects: Pick<ProjectsPort, "list"> | undefined) {
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let open = true;
    setRead({ kind: "loading" });
    // Names only: without them the ids are still shown and said to have no name.
    const named = new Promise<unknown>((resolve) => resolve(projects?.list())).then(projectNames, () => projectNames(undefined));
    Promise.all([port.diagnostics(), port.team(), roster.agents(), named]).then(
      ([diagnostics, team, agents, names]) => {
        const conditions = conditionsOf(diagnostics, team, agents);
        if (open) setRead(conditions === null ? { kind: "failed" } : { kind: "ready", names, ...conditions });
      },
      () => { if (open) setRead({ kind: "failed" }); },
    );
    return () => { open = false; };
  }, [port, roster, projects, attempt]);
  return { read, retry: () => setAttempt((n) => n + 1) };
}

/** «P» and «G» of the server in the words of the block «Среда» (D1155); another value is shown as it came. */
const envWord = (mode: string): string => (mode === "P" || mode === "G" ? diagT(`diag.env.mode${mode}`) : mode);

const hostLine = (t: S1Translator, { hostId, envMode, isolation, topologyChecked }: HostRecord): string =>
  t(topologyChecked ? "s1.release.host" : "s1.release.hostUnchecked", { host: hostId, mode: envWord(envMode), isolation });

/** A broken stored setting is said in the header's words, not as an empty one. */
function Projects({ t, team: { launch, invalid }, names }: { readonly t: S1Translator; readonly team: TeamView; readonly names: Names }) {
  if (invalid.includes("allowedProjects")) return <p>{t("s1.projects.invalid")}</p>;
  if (launch.allowedProjects.length === 0) return <p>{t("s1.projects.none")}</p>;
  const named = launch.allowedProjects.map((id) => {
    const name = names.get(id);
    return name === undefined ? t("s1.release.projectUnnamed", { id }) : `${name} · ${id}`;
  });
  return <p>{t("s1.release.projects", { names: named.join(", ") })}</p>;
}

function Models({ t, agents }: { readonly t: S1Translator; readonly agents: readonly AgentView[] }) {
  const published = agents.filter((agent) => !agent.archived && agent.publishedRevId !== null && agent.current !== null);
  if (published.length === 0) return <p>{t("s1.release.noAgents")}</p>;
  return published.map((agent) => (
    <p key={agent.profileId}>
      {t(agent.revisions[0]?.state === "draft" ? "s1.release.draftModel" : "s1.release.model", { name: agent.name, model: agent.current!.model.modelId })}
    </p>
  ));
}

function Shown({ t, conditions: { state, team, agents, barrier, names } }: { readonly t: S1Translator; readonly conditions: Conditions & { readonly names: Names } }) {
  return (
    <>
      <p>{t(MODE[team.launch.permissionMode as keyof typeof MODE] ?? "s1.mode.invalid")}</p>
      <Projects t={t} team={team} names={names} />
      {state.hosts.length === 0 ? <p>{t("s1.release.noHost")}</p> : state.hosts.map((host) => <p key={host.hostId}>{hostLine(t, host)}</p>)}
      <Models t={t} agents={agents} />
      <HeldList t={t} hold={state.hold} />
      {barrier === null ? null : <p role="alert">{t(`s1.hold.${barrier}`)}</p>}
      {releaseBlocks(state.hold).map((block) => <p key={block} role="alert">{t(BLOCKED[block])}</p>)}
    </>
  );
}

/** What the window says above its buttons: the reading, its failure with a retry, or the conditions and the risk. */
function Body({ t, read, retry, accepted, onAccept }: {
  readonly t: S1Translator;
  readonly read: Read;
  readonly retry: () => void;
  readonly accepted: boolean;
  readonly onAccept: (accepted: boolean) => void;
}) {
  if (read.kind === "loading") return <p role="status">{t("common.loading")}</p>;
  if (read.kind !== "ready") return <p role="alert">{t("s1.release.unread")} <button type="button" onClick={retry}>{t("common.retry")}</button></p>;
  return (
    <>
      <Shown t={t} conditions={read} />
      <label>
        <input type="checkbox" checked={accepted} onChange={(event) => onAccept(event.target.checked)} />
        <span>{t("s1.release.risk", { mode: MODES[0] })}</span>
      </label>
    </>
  );
}

/** What the owner may sign now: the shown state, with nothing against it and the risk acknowledged. */
function signable(read: Read, accepted: boolean): ReleaseState | null {
  if (read.kind !== "ready" || !accepted) return null;
  return read.barrier === null && releaseBlocks(read.state.hold).length === 0 ? read.state : null;
}

export function ReleaseWindow({ t, port, roster, projects, onClose, onRelease }: {
  readonly t: S1Translator;
  readonly port: S1Port;
  readonly roster: Pick<RosterPort, "agents">;
  readonly projects: Pick<ProjectsPort, "list"> | undefined;
  readonly onClose: () => void;
  readonly onRelease: (input: { readonly bootId: string; readonly pendingHash: string }) => void;
}) {
  const { read, retry } = useConditions(port, roster, projects);
  const [accepted, setAccepted] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // The window is long: it shows its start, not the buttons the focus is on.
  useEffect(() => {
    const dialog = box.current?.querySelector('[role="dialog"]');
    if (dialog) dialog.scrollTop = 0;
  }, [read.kind]);
  const state = signable(read, accepted);
  return (
    <div ref={box}>
      <DialogFrame title={t("s1.release.title")} onClose={onClose}>
        <Body t={t} read={read} retry={retry} accepted={accepted} onAccept={setAccepted} />
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" disabled={state === null} onClick={() => { if (state !== null) onRelease({ bootId: state.bootId, pendingHash: state.hold.heldHash }); }}>
            {t("s1.hold.release")}
          </button>
        </div>
      </DialogFrame>
    </div>
  );
}
