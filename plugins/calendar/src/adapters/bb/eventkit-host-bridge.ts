import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { CalendarEvent, CalendarRef, EventDraft } from "../../core/calendar-provider.ts";
import type { EventKitBridge } from "./eventkit-calendar.ts";

type Reply = { id: string; ok: boolean; result?: unknown; error?: string };
export type EventKitHostBridgeOptions = { helperPath: string; spawnProcess?: typeof spawn };
export type EventKitHostBridge = EventKitBridge & { status(): Promise<{ authorization: number }>; dispose(): void };
export function createEventKitHostBridge(options: EventKitHostBridgeOptions): EventKitHostBridge {
  const launch = options.spawnProcess ?? spawn;
  let child: ChildProcessWithoutNullStreams | null = null;
  let disposed = false;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  function start() {
    if (disposed) throw new Error("EventKit helper has been disposed");
    if (child) return;
    const process = launch(options.helperPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    child = process;
    const fail = () => { if (child !== process) return; child = null; for (const waiter of pending.values()) waiter.reject(new Error("EventKit helper stopped")); pending.clear(); };
    createInterface({ input: process.stdout }).on("line", (line) => {
      let message: Reply;
      try { message = JSON.parse(line) as Reply; } catch { return; }
      const waiter = pending.get(message.id); if (!waiter) return;
      pending.delete(message.id);
      if (message.ok) waiter.resolve(message.result);
      else waiter.reject(new Error(message.error ?? "EventKit helper failed"));
    });
    process.on("error", fail);
    process.on("exit", fail);
    process.stdin.on("error", fail);
    process.stderr.on("data", () => { /* Helper diagnostics may contain private calendar data. */ });
  }
  function call<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    start(); const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
      child!.stdin.write(`${JSON.stringify({ id, op, ...input })}\n`, (error) => { if (error) { pending.delete(id); reject(new Error("Could not send request to EventKit helper")); } });
    });
  }
  return {
    async status() { return call<{ authorization: number }>("status"); },
    dispose() {
      disposed = true;
      const current = child;
      child = null;
      for (const waiter of pending.values()) waiter.reject(new Error("EventKit helper has been disposed"));
      pending.clear();
      current?.kill();
    },
    async requestAccess() { const result = await call<{ granted: boolean }>("requestAccess"); return result.granted; },
    async listCalendars() { return call<CalendarRef[]>("listCalendars"); },
    async listEvents(calendarId, range) { return call<CalendarEvent[]>("listEvents", { calendarId, ...range }); },
    async findMeetingEvent(calendarId, meetingId) { return call<CalendarEvent | null>("findMeetingEvent", { calendarId, meetingId }); },
    async createEvent(calendarId, draft: EventDraft) { return call<CalendarEvent>("createEvent", { ...draft, calendarId }); },
    async updateEvent(calendarId, eventId, changes, expectedVersion, originalStart) { return call<CalendarEvent>("updateEvent", { ...changes, calendarId, eventId, expectedVersion, originalStart }); },
    async deleteEvent(calendarId, eventId, expectedVersion, mutation) { await call("deleteEvent", { calendarId, eventId, expectedVersion, mutation }); },
  };
}
