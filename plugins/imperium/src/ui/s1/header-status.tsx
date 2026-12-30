// The header of slice S1 (card P4-14): the team, the launch settings, the spend, the gate of the selected task and the
// states that close the launch. P4-14's second step mounts it and gives it the real port.
import { rosterT } from "../roster/text.ts";
import { executorAdvice } from "./executor-advice.tsx";
import { LAUNCH_STYLE } from "./launch-style.ts";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import type { ProjectsPort, S1Port, SafetyPort, TeamView } from "../ports.ts";
import { catalogueText, afterColon } from "../refusal-text.ts";
import { useRead } from "../state/use-read.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { holdOf } from "./hold-state.ts";
import { launchNotes } from "./launch-states.ts";
import { launchVerdict, ownOf, type Known, type LaunchGate, type Own, type Verdict, type Why } from "./launch-verdict.ts";
import { LaunchSettings, LaunchSummary } from "./launch-settings.tsx";
import { confirmedBy, settingsOf, type Settled, type SettingCommands, type TeamRead } from "./setting-commands.ts";
import { SafetySlice, useCampaigns, useSafety } from "./safety-slice.tsx";
import { SettingReport } from "./setting-report.tsx";
import { taskSeen } from "./task-facts.ts";
import { TeamControls } from "./team-controls.tsx";
import { s1T, type S1Translator } from "./text.ts";

const STYLE = `
[data-part="s1-header"] { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 12px; color: var(--foreground); }
[data-part="s1-header"] [data-part="team"], [data-part="s1-header"] [data-part="role"] { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
[data-part="s1-header"] [data-part="team"] { gap: 4px 12px; }
[data-part="s1-header"] [data-part="muted"] { color: var(--muted-foreground); }
[data-part="s1-header"] [data-part="invalid"], [data-part="s1-header"] [data-part="state"] { font-weight: 600; color: var(--destructive, currentColor); }
[data-part="s1-header"] p { margin: 0; }
[data-part="s1-header"] [data-part="thaw"] { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 6px; overflow-wrap: anywhere; }
[data-part="s1-header"] [data-part="freeze"] { display: inline-flex; overflow-wrap: anywhere; max-width: 100%; flex-wrap: wrap; align-items: center; gap: 4px; }
[data-part="s1-header"] [data-part="freeze"]:empty { display: none; }
[data-part="s1-header"] [data-part="verdict"] { font-weight: 600; overflow-wrap: anywhere; }
[data-part="s1-header"] [data-part="verdict"][data-kind="closed"] { color: var(--destructive, currentColor); }
[data-part="s1-header"] > button, [data-part="s1-header"] [data-part="role"] button, [data-part="s1-header"] :is([data-part="freeze"], [data-part="thaw"]) > button { min-width: 28px; min-height: 28px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 2px 8px; }
[data-part="s1-header"] button[aria-disabled="true"], [data-part="s1-header"] button:disabled { opacity: 0.5; }
[data-part="s1-header"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
/* Fixed to the screen: the header can be taller than what is left under it (280x500). */
[data-part="s1-header"] [data-part="window"] { position: fixed; top: 8px; right: 8px; z-index: 50; width: min(360px, calc(100vw - 16px)); margin: 0; }
[data-part="s1-header"] [data-part="window"] [role="dialog"] { max-height: calc(100vh - 16px); overflow: auto; }
[data-part="s1-header"] [data-part="window"] label { display: flex; align-items: baseline; gap: 6px; padding: 3px 0; }
[data-part="s1-header"] [data-part="window"] input[type="checkbox"] { flex: none; width: auto; min-height: 0; margin: 0; padding: 0; }
`;

/** The team as last read; `after` counts the command answers it was asked after. */
function useTeam(port: S1Port, commands: SettingCommands, { answered, conflict }: Settled, revision: string) {
  const { data, failed, load } = useRead(async () => {
    const after = commands.state().answered;
    return { team: await port.team(), after };
  }, `${revision}:${answered}`);
  // Only an accepted read is heard: a late one that `useRead` drops says nothing about what is stored now.
  useEffect(() => {
    if (data !== undefined) commands.observe(data.team, data.after);
  }, [commands, data]);
  const stored: TeamRead = { team: data?.team, after: data?.after ?? 0, failed };
  if (data === undefined) return { data: undefined, failed, load, stored };
  const { team, after } = data;
  // A conflict names the current limits: they are shown until a read asked after it answers.
  const named = (role: "executors" | "reviewers") => {
    const limit = after < answered ? conflict?.[role] : undefined;
    return typeof limit === "number" ? { ...team[role], limit } : team[role];
  };
  return { data: { ...team, executors: named("executors"), reviewers: named("reviewers") } as TeamView, failed, load, stored };
}

function Team({ t, port, bind, revision, projects, commands, settled, read }: {
  readonly t: S1Translator;
  readonly port: S1Port;
  readonly bind: ReactNode;
  readonly projects: Pick<ProjectsPort, "list"> | undefined;
  readonly revision: string;
  readonly commands: SettingCommands;
  readonly settled: Settled;
  readonly read: ReturnType<typeof useTeam>;
}) {
  const { data: team, failed, load, stored } = read;
  const { outcomes } = settled;
  if (team === undefined) {
    if (!failed) return <span role="status">{t("common.loading")}</span>;
    return <span role="alert">{t("s1.team.failed")} <button type="button" onClick={load}>{t("common.retry")}</button></span>;
  }
  return (
    <>
      {failed && <span role="alert">{t("s1.team.failed")} <button type="button" onClick={load}>{t("common.retry")}</button></span>}
      <TeamControls t={t} team={team} busy={failed || outcomes.team?.kind === "sending"}
        onSet={(input) => commands.send("team", input, "team_limits_conflict", (id) => port.setTeam(input, id))} />
      <SettingReport t={t} name="team" outcome={confirmedBy("team", outcomes.team, stored)} />

      <LaunchSettings bind={bind} revision={revision} t={t} team={team} busy={failed || outcomes.launch?.kind === "sending"} projects={projects}
        onSend={(input) => commands.send("launch", input, "launch_settings_conflict", (id) => port.setLaunch(input, id))} />
      <SettingReport t={t} name="launch" outcome={confirmedBy("launch", outcomes.launch, stored)} />
    </>
  );
}

function Spend({ t, port, projectId, revision }: { readonly t: S1Translator; readonly port: S1Port; readonly projectId: string | null; readonly revision: string }) {
  const read = useRead(projectId === null ? undefined : () => port.workspace(projectId), `${revision}:${projectId}`, projectId ?? "");
  const spend = read.data?.spend ?? null;
  return typeof spend === "number" ? <span>{t("s1.spend", { spend })}</span> : null;
}

function whyText(t: S1Translator, why: Why, gate: LaunchGate | undefined): string {
  if ("key" in why) return t(why.key);
  if (why.server === "executor_not_attested") return afterColon(gate?.newer ? rosterT("roster.model.pinned") : executorAdvice(gate?.provider));
  const text = why.server === null ? undefined : catalogueText(t, `error.${why.server}`);
  return text === undefined ? t("s1.gate.unnamed") : afterColon(text);
}

const SAID = {
  checking: "s1.verdict.checking", chooseTask: "s1.verdict.chooseTask", unconnected: "s1.gate.none", open: "s1.gate.open",
  running: "s1.verdict.running", stopped: "s1.verdict.stopped", accepted: "s1.verdict.accepted",
} as const;

/** The one answer about the launch (D937). */
function VerdictLine({ t, verdict, gate }: { readonly t: S1Translator; readonly verdict: Verdict; readonly gate: LaunchGate | undefined }) {
  const text = verdict.kind === "closed"
    ? t("s1.gate.closed", { reason: verdict.reasons.map((why) => whyText(t, why, gate)).join("; ") })
    : t(SAID[verdict.kind]);
  return <p data-part="verdict" data-kind={verdict.kind} role="status" tabIndex={-1}>{text}</p>;
}

function States({ t, read }: { readonly t: S1Translator; readonly read: Known<unknown> }) {
  if (read.failed) return <span data-part="state" role="alert">{t("s1.state.unknown")}</span>;
  if (read.data === undefined) return null;
  return (
    <>
      {launchNotes(read.data).map(({ key, params, reason }) => {
        const cause = reason === undefined ? undefined : catalogueText(t, reason);
        return <span key={key} data-part="state" role="status">{t(key, params)}{cause === undefined ? "" : `. ${cause}`}</span>;
      })}
    </>
  );
}

/** Reads the task for the words of the header (D1155); absent: the header says only what the gate says. */
export type TaskReader = (taskId: string) => Promise<unknown>;

/** What the task says of itself; a read that fails or is not its shape says nothing. */
const ownState = (task: TaskReader | undefined, taskId: string): Promise<Own | null> =>
  task === undefined ? Promise.resolve(null) : task(taskId).then((details) => {
    const seen = taskSeen(details);
    return seen?.target.id === taskId ? ownOf(seen) : null;
  }, () => null);

/**
 * Допуск и состояние задачи читаются вместе, чтобы состояние могло объяснить отказ. Остальные запреты видны сразу.
 * После команды настройки допуск читается заново (D979).
 */
function useGate(port: S1Port, task: TaskReader | undefined, taskId: string | null, { outcomes, answered }: Settled, revision: string): { readonly gate: Known<LaunchGate> | null; readonly own: Own | null } {
  const read = useRead(taskId === null ? undefined : async () => {
    const admission = port.launchGate(taskId);
    const own = ownState(task, taskId);
    const gate = await admission;
    if (gate?.allowed === false && gate.reason !== "attempt_exists" && gate.reason !== "task_not_ready") return [gate, null] as const;
    return [gate, await own] as const;
  }, `${revision}:${taskId}:${answered}`, `${taskId}:${answered}`);
  if (taskId === null) return { gate: null, own: null };
  const sending = outcomes.team?.kind === "sending" || outcomes.launch?.kind === "sending";
  if (sending) return { gate: { failed: false }, own: null };
  return { gate: { failed: read.failed, data: read.data?.[0] }, own: read.data?.[1] ?? null };
}

/** The reads of the slice live together: the verdict counts what every part shows. */
function Slice({ t, store, bind, port, projects, task, safety, onDiagnostics }: {
  readonly t: S1Translator;
  readonly store: UiStore;
  readonly port: S1Port;
  readonly bind: ReactNode;
  readonly projects: Pick<ProjectsPort, "list"> | undefined;
  readonly task: TaskReader | undefined;
  readonly safety: SafetyPort | undefined;
  readonly onDiagnostics: (() => void) | undefined;
}) {
  const revision = useUiValue(store, (s) => `${s.revision}:${s.reconnects}`);
  const projectId = useUiValue(store, (s) => s.view.projectId);
  const taskId = useUiValue(store, (s) => s.selectedTaskId);
  const commands = settingsOf(port);
  const settled = useSyncExternalStore(commands.subscribe, commands.state);
  const diagnostics = useRead(() => port.diagnostics(), revision);
  const team = useTeam(port, commands, settled, revision);
  const { gate, own } = useGate(port, task, taskId, settled, revision);
  // A team read before the last command answered says nothing about what is stored now.
  const current = team.stored.after < settled.answered ? { data: undefined, failed: team.failed } : team;
  const verdict = launchVerdict({ diagnostics, team: current, gate, own });
  const protect = useSafety(safety);
  const campaigns = useCampaigns(safety, projectId, `${revision}:${protect.settled.answered}`);
  const initial = taskId === null && verdict.kind === "closed" && verdict.reasons.some((r) => "key" in r && r.key === "s1.why.noProjects")
    && verdict.reasons.every((r) => "key" in r && (r.key === "s1.why.noProjects" || r.key === "s1.why.provider"));
  return (
    <>
      {campaigns.frozen
        // Пока запуски заморожены, показываем это рядом с действием снятия.
        ? <p data-part="verdict" data-kind="closed" role="status" tabIndex={-1}>{t("s1.freeze.done")}</p>
        : initial ? null : <VerdictLine t={t} verdict={verdict} gate={gate?.data} />}
      {safety === undefined ? null : <SafetySlice t={t} safety={safety} protect={protect} campaigns={campaigns} />}
      <States t={t} read={diagnostics} />
      {/* The held rows and their release are in «Диагностика» (D1060). */}
      {onDiagnostics !== undefined && holdOf(diagnostics.data) !== null
        ? <button type="button" data-part="to-diagnostics" onClick={onDiagnostics}>{t("s1.hold.open")}</button> : null}
      <Team revision={revision} bind={bind} t={t} port={port} projects={projects} commands={commands} settled={settled} read={team} />
      <details data-part="current-launch">
        <summary>{t("s1.launch.info")}</summary>
        {team.data && <LaunchSummary t={t} team={team.data} />}
        <Spend t={t} port={port} projectId={projectId} revision={revision} />
      </details>
    </>
  );
}

export function HeaderStatus({ store, bind, port, projects, task, safety, onDiagnostics, t = s1T }: {
  readonly store: UiStore;
  /** Absent: the slice shows its fixed team and nothing can be changed. */
  readonly port?: S1Port | undefined;
  readonly bind?: ReactNode;
  readonly projects?: Pick<ProjectsPort, "list"> | undefined;
  readonly task?: TaskReader | undefined;
  /** The protective commands; absent: the header has no buttons for them. */
  readonly safety?: SafetyPort | undefined;
  /** Opens «Диагностика», where the hold is; absent: no button for it. */
  readonly onDiagnostics?: (() => void) | undefined;
  readonly t?: S1Translator;
}) {
  return (
    <div data-part="s1-header">
      <style>{STYLE}{LAUNCH_STYLE}</style>
      {port === undefined ? <span>{t("s1.team.default")}</span> : <Slice bind={bind} t={t} store={store} port={port} projects={projects} task={task} safety={safety} onDiagnostics={onDiagnostics} />}
    </div>
  );
}
