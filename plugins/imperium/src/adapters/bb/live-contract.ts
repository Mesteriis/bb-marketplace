import { z } from "zod";
import { CheckCommand } from "../../core/domain/pipeline-commands.ts";
import { livePath } from "../../core/domain/project-passport.ts";
import { LIVE_MAX_MS, LIVE_SHOT_BYTES } from "../../core/ports/live.ts";
import { SHA } from "./request-branch-git.ts";
import { HostProgram } from "./host-program.ts";

export const LIVE_TOOL = "imperium_live";
export const LIVE_LEASE_MS = 8_000;
export const LIVE_READY_MS = 5 * 60_000;
export const LIVE_POLL_MS = 20_000;
export const LIVE_TEXT_BYTES = 64 * 1024;
const selector = z.string().min(1).max(500);
export const LiveAct = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("http"), path: livePath, method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
    type: z.string().regex(/^[\w.+-]+\/[\w.+-]+(?:; ?charset=[\w-]+)?$/u).max(100).optional(), body: z.string().max(8000).optional() }),
  z.strictObject({ kind: z.literal("open"), path: livePath }),
  z.strictObject({ kind: z.literal("click"), selector }),
  z.strictObject({ kind: z.literal("fill"), selector, value: z.string().max(2000) }),
  z.strictObject({ kind: z.literal("press"), selector, key: z.enum(["Tab", "Enter", "Space", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) }),
  z.strictObject({ kind: z.literal("text"), selector }),
  z.strictObject({ kind: z.literal("shot") }),
]);

export const LiveReply = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(false), reason: z.string().max(80), text: z.string().max(LIVE_TEXT_BYTES).optional(), dialog: z.string().max(LIVE_TEXT_BYTES).optional() }),
  z.strictObject({ ok: z.literal(true), port: z.number().int().min(1).max(65535).optional(), browser: z.boolean().optional(),
    state: z.enum(["starting", "ready"]).optional(), listensAll: z.boolean().optional(),
    status: z.number().int().optional(), text: z.string().max(LIVE_TEXT_BYTES).optional(), dialog: z.string().max(LIVE_TEXT_BYTES).optional(),
    png: z.string().max(4 * Math.ceil(LIVE_SHOT_BYTES / 3)).optional() }),
]);

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u);
const session = { id };
const Start = z.strictObject({ ...session, repository: z.string().min(1).max(4096), head: z.string().regex(SHA),
  command: CheckCommand, ready: livePath, stop: CheckCommand.nullable(), ttlMs: z.number().int().min(1).max(LIVE_MAX_MS) });
export const liveHostContract = {
  liveStart: { input: Start.extend({ programs: z.tuple([HostProgram, HostProgram]) }), output: LiveReply },
  liveWait: { input: z.strictObject(session), output: LiveReply },
  liveAct: { input: z.strictObject({ ...session, act: LiveAct }), output: LiveReply },
  liveBeat: { input: z.strictObject(session), output: LiveReply },
  liveStop: { input: z.strictObject(session), output: LiveReply },
};

export type LiveStart = z.output<typeof Start>;
export type LiveHostStart = z.output<typeof liveHostContract.liveStart.input>;
export type LiveAction = z.output<typeof LiveAct>;
export type LiveAnswer = z.output<typeof LiveReply>;
export const liveRefusal = (reason: string): LiveAnswer => ({ ok: false, reason });
