// The one answer of the header about the launch (P4-14, D937): every condition the header shows is counted, and what
// is unknown or not read yet never gives «доступен». The server decides; this only keeps the header from contradicting
// itself.
import type { UiS1Key } from "../../core/i18n/keys/ui-s1.ts";
import type { S1Port, TeamView } from "../ports.ts";
import { launchConnected, launchNotes } from "./launch-states.ts";
import { MODES, ATTESTABLE_PROVIDERS } from "./launch-values.ts";

export type LaunchGate = Awaited<ReturnType<S1Port["launchGate"]>>;

/** A read as the header holds it: no data and no failure means it has not answered yet. */
export interface Known<T> {
  readonly data?: T | undefined;
  readonly failed: boolean;
}

/** A reason of its own, or the one the server's admission names (`null`: it names none). */
export type Why = { readonly key: UiS1Key } | { readonly server: string | null };

/** What the selected task says of why nothing is launched now (D1155): a normal course, not a refusal. */
export type Own = "running" | "stopped" | "accepted";

export type Verdict =
  | { readonly kind: "closed"; readonly reasons: readonly Why[] }
  | { readonly kind: "checking" | "chooseTask" | "unconnected" | "open" | Own };

/** `null`: the read has not answered yet. */
type Reasons = readonly Why[] | null;

const why = (key: UiS1Key): Why => ({ key });

const NOTES: Partial<Record<UiS1Key, UiS1Key>> = {
  "s1.state.unconnected": "s1.why.unconnected", "s1.state.unknown": "s1.why.unknown",
  "s1.state.starting": "s1.why.starting", "s1.state.failed": "s1.why.failed",
  "s1.state.reconcile": "s1.why.reconcile", "s1.state.journal": "s1.why.journal",
  "s1.state.safe": "s1.why.safe", "s1.state.readOnly": "s1.why.readOnly", "s1.state.held": "s1.why.held", "s1.state.heldUnread": "s1.why.held",
};

/** Every state the header names closes the launch. */
function diagnosticsReasons({ data, failed }: Known<unknown>): Reasons {
  if (failed) return [why("s1.why.unknown")];
  if (data === undefined) return null;
  const said = launchNotes(data).map(({ key }) => why(NOTES[key]!));
  return said.length === 0 && !launchConnected(data) ? [why("s1.why.unconnected")] : said;
}

/** Only the executors take a place of a launch. */
function placeReason({ limit, live }: TeamView["executors"]): UiS1Key | undefined {
  if (limit === null) return "s1.why.limit";
  if (live === null) return "s1.why.live";
  return live >= limit ? "s1.why.full" : undefined;
}

const modeReason = (mode: string): UiS1Key | undefined => ((MODES as readonly string[]).includes(mode) ? undefined : "s1.why.mode");

function projectsReason({ launch, invalid }: TeamView): UiS1Key | undefined {
  if (invalid.includes("allowedProjects")) return "s1.why.projectsInvalid";
  return launch.allowedProjects.length === 0 ? "s1.why.noProjects" : undefined;
}

function providerReason({ launch, invalid }: TeamView): UiS1Key | undefined {
  if (invalid.includes("attestedProviders")) return "s1.why.providersInvalid";
  return ATTESTABLE_PROVIDERS.some((provider) => launch.attestedProviders.includes(provider)) ? undefined : "s1.why.provider";
}

function teamReasons({ data: team, failed }: Known<TeamView>): Reasons {
  if (failed) return [why("s1.why.team")];
  if (team === undefined) return null;
  return [placeReason(team.executors), modeReason(team.launch.permissionMode), projectsReason(team), providerReason(team)]
    .flatMap((key) => (key === undefined ? [] : [why(key)]));
}

/** The admission of the selected task; `null`: no task, so nothing to count. */
function gateReasons(gate: Known<LaunchGate> | null): Reasons {
  if (gate === null) return [];
  if (gate.failed) return [why("s1.why.gate")];
  if (gate.data === undefined) return null;
  return gate.data === null || gate.data.allowed === true ? [] : [{ server: gate.data.reason }];
}

/** An attempt on its way. A lost or unknown one is not: the owner has something to do about it. */
const GOING: ReadonlySet<string> = new Set(["queued", "dispatching", "running", "awaiting_input", "stop_requested"]);

/** «Stopped» only when BB confirmed it: an unconfirmed stop keeps its warning. */
export function ownOf(task: { readonly phase: string; readonly attempt: string | null; readonly stopProven: boolean } | null): Own | null {
  if (task === null) return null;
  if (task.phase === "accepted") return "accepted";
  if (task.attempt === "stopped") return task.stopProven ? "stopped" : null;
  return task.attempt !== null && GOING.has(task.attempt) ? "running" : null;
}

/** The refusal of the admission each of them explains. */
const EXPLAINS: Readonly<Record<Own, string>> = { running: "attempt_exists", stopped: "task_not_ready", accepted: "task_not_ready" };

const busyPlace = (reason: Why): boolean => "key" in reason && reason.key === "s1.why.full";

/** Every reason is the task's own: the refusal it explains, and the place that its attempt or another one holds. */
function explained(reasons: readonly Why[], own: Own | null): own is Own {
  if (own === null) return false;
  const its = (reason: Why) => "server" in reason && reason.server === EXPLAINS[own];
  return reasons.some(its) && reasons.every((reason) => its(reason) || busyPlace(reason));
}

/**
 * Reasons that are not a refusal; undefined: they decide as they are. While another read is on its way nothing calm is
 * said either, as it may bring a real ban. A busy place alone does not scare while the admission is being read: it may
 * be the task's own attempt.
 */
function calmVerdict(reasons: readonly Why[], found: readonly Reasons[], own: Own | null): Verdict | undefined {
  if (explained(reasons, own)) return { kind: found.includes(null) ? "checking" : own };
  return found[2] === null && reasons.every(busyPlace) ? { kind: "checking" } : undefined;
}

export function launchVerdict(input: {
  readonly diagnostics: Known<unknown>;
  readonly team: Known<TeamView>;
  readonly gate: Known<LaunchGate> | null;
  /** Read together with the gate; null: it says nothing. */
  readonly own?: Own | null;
}): Verdict {
  const found = [diagnosticsReasons(input.diagnostics), teamReasons(input.team), gateReasons(input.gate)];
  const full = found[1]?.some(busyPlace);
  const reasons = found.flatMap((list) => list ?? []).filter((reason) =>
    !full || !("server" in reason && reason.server === "launch_limit_reached"));
  const calm = calmVerdict(reasons, found, input.own ?? null);
  if (calm !== undefined) return calm;
  if (reasons.length > 0) return { kind: "closed", reasons };
  if (found.includes(null)) return { kind: "checking" };
  if (input.gate === null) return { kind: "chooseTask" };
  return { kind: input.gate.data === null ? "unconnected" : "open" };
}
