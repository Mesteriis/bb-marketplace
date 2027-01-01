import { createHash, randomUUID } from "node:crypto";
import { LIVE_MAX_MS, LIVE_SHOT_BYTES, type LiveBasis, type LiveEvidencePort } from "../../core/ports/live.ts";
import { liveRefusal, type LiveAction, type LiveAnswer, type LiveStart } from "./live-contract.ts";

export type LiveActor = { readonly threadId: string; readonly projectId: string };
export type LiveGrant = LiveBasis & { readonly project: string };
export type LiveLocation = { readonly hostId: string; readonly path: string };
export type LiveCommand =
  | { readonly action: "start"; readonly head: string; readonly command?: string; readonly ready?: string; readonly stop?: string | null }
  | { readonly action: "act"; readonly head: string; readonly act: LiveAction }
  | { readonly action: "wait" | "stop"; readonly head: string };
type Launch = { command: string; ready: string; stop: string | null };
type AgentAnswer = Omit<LiveAnswer, "png"> & { shot?: string; recorded?: boolean };

export interface LiveHostPort {
  start(where: LiveLocation, input: LiveStart, signal: AbortSignal): Promise<LiveAnswer>;
  wait(where: LiveLocation, id: string, signal: AbortSignal): Promise<LiveAnswer>;
  act(where: LiveLocation, input: { id: string; act: LiveAction }, signal: AbortSignal): Promise<LiveAnswer>;
  beat(where: LiveLocation, id: string): Promise<LiveAnswer>;
  stop(where: LiveLocation, id: string): Promise<LiveAnswer>;
}

interface Deps {
  access(actor: LiveActor): LiveGrant | undefined;
  locate(actor: LiveActor, signal: AbortSignal): Promise<LiveLocation | undefined>;
  clean(text: string): string | null;
  now(): number;
  host: LiveHostPort;
  evidence?: LiveEvidencePort;
  /** Возвращает способ запуска и запись паспорта, которую можно заменить после готовности. */
  launch?(grant: LiveGrant, input: Extract<LiveCommand, { action: "start" }>): { input: Launch; ready?(): void } | undefined;
}

interface Session {
  readonly id: string;
  readonly actor: LiveActor;
  readonly grant: LiveGrant;
  readonly until: number;
  readonly rememberRun: (() => void) | undefined;
  where?: LiveLocation;
  busy: boolean;
  state: "starting" | "ready" | "failed";
  receipt?: AgentAnswer;
}

const same = (left: LiveGrant, right: LiveGrant | undefined): boolean => right !== undefined &&
  left.attemptId === right.attemptId && left.campaignId === right.campaignId && left.head === right.head &&
  left.basis === right.basis && left.round === right.round && left.project === right.project;

function printable(answer: LiveAnswer, clean: Deps["clean"]): AgentAnswer {
  const { text, dialog, ...rest } = answer;
  if ("png" in rest) delete rest.png;
  const masked = text === undefined ? undefined : clean(text)?.slice(-4000);
  const safeDialog = dialog === undefined ? null : clean(dialog);
  return { ...rest, ...(masked === undefined ? {} : { text: masked }),
    ...(safeDialog == null ? {} : { dialog: [...safeDialog].slice(0, 300).join("") }) };
}

function evidenceBasis({ campaignId, attemptId, head, basis, round }: LiveGrant): LiveBasis {
  return { campaignId, attemptId, head, basis, round };
}

function saveShot(at: LiveBasis, session: string, raw: string, evidence: LiveEvidencePort | undefined) {
  if (raw.length > 4 * Math.ceil(LIVE_SHOT_BYTES / 3)) return liveRefusal("shot_too_large");
  const png = Buffer.from(raw, "base64");
  if (png.length > LIVE_SHOT_BYTES) return liveRefusal("shot_too_large");
  if (png.length < 8 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return liveRefusal("shot_invalid");
  const id = randomUUID();
  const saved = evidence?.shot(at, session, { id, attemptId: at.attemptId, sha256: createHash("sha256").update(png).digest("hex"), png });
  return saved ? { ok: true as const, shot: id } : liveRefusal("shot_not_saved");
}

export function createLiveController(deps: Deps) {
  const sessions = new Map<string, Session>();
  let closed = false;
  const current = (session: Session) => sessions.get(session.grant.attemptId) === session && !closed &&
    deps.now() < session.until && same(session.grant, deps.access(session.actor));

  async function stop(session: Session) {
    if (sessions.get(session.grant.attemptId) !== session) return { ok: true as const };
    sessions.delete(session.grant.attemptId);
    return session.where ? deps.host.stop(session.where, session.id).catch(() => liveRefusal("host_unavailable")) : { ok: true as const };
  }

  function progress(session: Session, answer: LiveAnswer, signal: AbortSignal): AgentAnswer {
    if (!current(session) || signal.aborted) { session.state = "failed"; return liveRefusal("not_current_acceptor"); }
    if (!answer.ok) { session.state = "failed"; return printable(answer, deps.clean); }
    if (answer.state === "starting") return printable(answer, deps.clean);
    if (answer.port === undefined) { session.state = "failed"; return liveRefusal("invalid_host_reply"); }
    const recorded = deps.evidence?.ready(evidenceBasis(session.grant), session.id) ?? false;
    if (deps.evidence && !recorded) { session.state = "failed"; return liveRefusal("evidence_not_saved"); }
    session.rememberRun?.();
    session.receipt = { ...printable(answer, deps.clean), recorded };
    session.state = "ready";
    return session.receipt;
  }

  async function start(actor: LiveActor, grant: LiveGrant, input: Extract<LiveCommand, { action: "start" }>, signal: AbortSignal) {
    if (sessions.has(grant.attemptId)) return liveRefusal("already_started");
    const launch = deps.launch ? deps.launch(grant, input)
      : input.command ? { input: { command: input.command, ready: input.ready ?? "/", stop: input.stop ?? null } } : undefined;
    if (!launch) return liveRefusal("command_required");
    const session: Session = { id: randomUUID(), actor, grant, until: deps.now() + LIVE_MAX_MS, busy: true, state: "starting", rememberRun: launch.ready };
    if (deps.evidence && !deps.evidence.begin(evidenceBasis(grant), session.id)) return liveRefusal("evidence_not_saved");
    sessions.set(grant.attemptId, session);
    try {
      session.where = await deps.locate(actor, signal);
      if (!session.where || !current(session) || signal.aborted) {
        session.state = "failed";
        return liveRefusal("copy_unavailable");
      }
      const answer = await deps.host.start(session.where, { id: session.id, repository: session.where.path, head: grant.head,
        ...launch.input, ttlMs: Math.max(1, session.until - deps.now()) }, signal);
      return progress(session, answer, signal);
    } catch (error) {
      session.state = "failed";
      throw error;
    } finally {
      session.busy = false;
      if (session.state === "failed") await stop(session);
    }
  }

  async function wait(session: Session, signal: AbortSignal) {
    if (session.receipt) return session.receipt;
    if (session.busy || !session.where) return { ok: true as const, state: "starting" as const };
    session.busy = true;
    try { return progress(session, await deps.host.wait(session.where, session.id, signal), signal); }
    catch (error) { session.state = "failed"; throw error; }
    finally {
      session.busy = false;
      if (session.state === "failed") await stop(session);
    }
  }

  async function act(session: Session, action: LiveAction, signal: AbortSignal) {
    if (session.busy || session.state !== "ready" || !session.where) return liveRefusal("not_ready");
    session.busy = true;
    try {
      const answer = await deps.host.act(session.where, { id: session.id, act: action }, signal);
      if (!current(session) || signal.aborted) { await stop(session); return liveRefusal("not_current_acceptor"); }
      const shown = printable(answer, deps.clean);
      if (!answer.ok) return shown;
      const { id, grant } = session;
      const at = evidenceBasis(grant);
      const dialog = shown.dialog === undefined ? {} : { dialog: shown.dialog };
      if (action.kind === "shot") {
        const shot = answer.png === undefined ? liveRefusal("shot_invalid") : saveShot(at, id, answer.png, deps.evidence);
        return { ...shot, ...dialog };
      }
      if (deps.evidence && !deps.evidence.act(at, id, action.kind === "http" ? "http" : "browser")) return { ...liveRefusal("evidence_not_saved"), ...dialog };
      return shown;
    } finally { session.busy = false; }
  }

  return {
    async call(actor: LiveActor, input: LiveCommand, signal: AbortSignal): Promise<AgentAnswer> {
      const grant = deps.access(actor);
      if (closed || signal.aborted || grant?.head !== input.head) return liveRefusal("not_current_acceptor");
      if (input.action === "start") return start(actor, grant, input, signal);
      const session = sessions.get(grant.attemptId);
      if (!session || !same(session.grant, grant) || session.actor.threadId !== actor.threadId) return liveRefusal("not_started");
      if (input.action === "stop") return printable(await stop(session), deps.clean);
      return input.action === "act" ? act(session, input.act, signal) : wait(session, signal);
    },
    async sweep() {
      await Promise.all([...sessions.values()].map(async session => {
        if (!current(session)) { await stop(session); return; }
        if (session.where) {
          const answer = await deps.host.beat(session.where, session.id).catch(() => undefined);
          if (answer?.ok === false && session.state === "ready") await stop(session);
        }
      }));
    },
    async threadEnded(threadId: string) { await Promise.all([...sessions.values()].filter(session => session.actor.threadId === threadId).map(stop)); },
    async close() { closed = true; await Promise.all([...sessions.values()].map(stop)); },
  };
}
