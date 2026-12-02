import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { calendarWindow, civilDay, matchesIssue, matchingTargets, summarizeCalendar, uniqueTarget } from "../../../core/time/calendar.ts";
import { entry, remoteWorklog, timeSchemas } from "../../../core/time/contract.ts";
import type { CalendarEntry, Entry, JiraTime, ResolveTarget, Window } from "../../../core/time/contract.ts";
import { createHash } from "node:crypto";
import { recordedMinutes, scheduledMinutes, maxMinutes, subjectsOf } from "../../../core/meetings/queue.ts";
import { meetingGroups } from "../meetings/groups.ts";
import { registryTransaction } from "../registry/migration.ts";
import { meetingsSource, MeetingsUnavailable, type MeetingDetail, type MeetingsSource } from "../meetings/source.ts";
import { createMeetingStore } from "../meetings/store.ts";
import { reconcileJira, worklogKey } from "./jira-reconciliation.ts";
import { createTimeStore } from "./store.ts";

export const timeRpc = defineRpcContract(timeSchemas);

export type TimeRpcDependencies = {
  timeZone: string;
  resolve: ResolveTarget;
  jira: JiraTime;
  now?: () => Date;
  meetings?: MeetingsSource;
};

function refuse(code: "conflict" | "invalid" | "not_found", message: string): never {
  throw new experimental_PluginRpcRefusal({ code, message });
}

const duplicateMeeting = "Встреча уже внесена в учёт.";

export function registerTimeRpc(bb: BbPluginApi, {
  resolve, jira, timeZone, now = () => new Date(), meetings = meetingsSource(bb.sdk.plugins),
}: TimeRpcDependencies) {
  const storage = bb.storage.database();
  const db = {
    exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const store = createTimeStore(db);
  const meetingStore = createMeetingStore(db);
  const groups = meetingGroups(meetingStore);
  const dateOf = (startedAt: string) => civilDay(new Date(startedAt), timeZone);

  function importedIn(window: Window) {
    return store.imported(window).flatMap(row => {
      if (row.deleted || !row.issue_key || !row.day) return [];
      // MacTower stores seconds since the Unix epoch, with fractions in a REAL column.
      const started = row.started_at === null ? null : new Date(row.started_at * 1000);
      const day = started && Number.isFinite(started.getTime()) ? civilDay(started, timeZone) : row.day;
      return day >= window.from && day <= window.through ? [{ ...row, day, issue_key: row.issue_key }] : [];
    });
  }

  function get(id: string) {
    return store.get(id) ?? refuse("not_found", "Запись времени не найдена.");
  }

  function saveDraft(
    input: { id: string; taskId: string; projectId?: string; contractId?: string; comment: string },
    source: Entry["source"],
    startedAt: string,
    seconds: number | null,
    sourceId: string | null = null,
    /** Recording ids and event keys this entry writes off; each may be written once. */
    claims: readonly string[] = [],
  ) {
    const existing = store.get(input.id);
    if (existing) {
      if (existing.source !== source || existing.target.taskId !== input.taskId ||
          (input.projectId && existing.target.projectId !== input.projectId) ||
          (input.contractId && existing.target.contractId !== input.contractId) || existing.comment !== input.comment || existing.sourceId !== sourceId ||
          (source !== "timer" && (existing.startedAt !== startedAt || existing.seconds !== seconds))) {
        refuse("conflict", "Идентификатор уже используется другой записью.");
      }
      return existing;
    }

    const target = uniqueTarget(resolve, { day: dateOf(startedAt), taskId: input.taskId }, input.projectId, input.contractId)
      ?? refuse("conflict", "Для задачи и даты выберите однозначный проект с договором.");
    if ([sourceId, ...claims].some(subject => subject && (store.meeting(subject) || meetingStore.claimOf(subject)))) {
      refuse("conflict", duplicateMeeting);
    }
    if (source === "timer" && store.running()) refuse("conflict", "Таймер уже запущен.");
    const value = entry.parse({
      id: input.id, target, startedAt, seconds, comment: input.comment, source, sourceId,
      state: source === "timer" ? "running" : "draft", remoteId: null,
    });
    registryTransaction(db, () => {
      store.insert(value);
      meetingStore.claim(claims, value.id);
    });
    return value;
  }

  function finalize(value: Entry, worklog: unknown) {
    const remote = remoteWorklog.parse(worklog);
    const issue = value.target.jira!;
    if (remote.correlationId !== value.id || !matchesIssue(issue, remote) ||
        remote.seconds !== value.seconds || Math.floor(Date.parse(remote.startedAt) / 1000) !== Math.floor(Date.parse(value.startedAt) / 1000)) {
      refuse("conflict", "Запись Jira не совпадает с исходным списанием.");
    }
    const owner = store.remote(issue.instance, remote.remoteId);
    if (owner && owner.id !== value.id) refuse("conflict", "Запись Jira уже связана с другим списанием.");
    const updated: Entry = { ...value, state: "submitted", remoteId: remote.remoteId };
    return store.update(updated, "unknown") ? updated : get(value.id);
  }

  bb.rpc.register(timeRpc, {
    "time.manual": input => saveDraft(input, "manual", new Date(input.startedAt).toISOString(), input.seconds),
    "time.timerStart": input => saveDraft(input, "timer", now().toISOString(), null),
    "time.timerStop": ({ id }) => {
      const current = get(id);
      if (current.source !== "timer") refuse("invalid", "Запись создана без таймера.");
      if (current.state !== "running") return current;
      const elapsed = Math.floor((now().getTime() - Date.parse(current.startedAt)) / 1000);
      if (elapsed < 1 || elapsed > 31_536_000) refuse("invalid", "Длительность таймера должна быть от секунды до 365 дней.");
      const updated: Entry = { ...current, seconds: elapsed, state: "draft" };
      return store.update(updated, "running") ? updated : get(id);
    },
    "time.meeting": async (input, { experimental_signal: signal }) => {
      const { meetingId, eventKey, minutes, confirmed, ...draft } = input;
      const event = eventKey === undefined ? undefined : meetingStore.event(eventKey);
      if (eventKey !== undefined && !event) refuse("not_found", "Событие календаря не найдено.");
      // An event Meetings recorded is written by its recording, so all its identifiers name one meeting.
      const known = event && groups.groupOf(event.key);
      const recordingId = meetingId ?? known?.recording?.id ?? known?.meetingId ?? undefined;
      let detail: MeetingDetail | undefined;
      if (recordingId !== undefined) {
        try {
          detail = await meetings.get(recordingId, signal);
        } catch (error) {
          if (error instanceof MeetingsUnavailable) refuse("not_found", `Запись встречи недоступна: ${error.message}`);
          throw error;
        }
      }
      const chosen = (suggested: number | null) => {
        const value = minutes ?? suggested ?? refuse("invalid", "Укажите длительность встречи в минутах.");
        if (value > maxMinutes) refuse("invalid", `Длительность встречи — от 1 до ${maxMinutes} минут.`);
        return value * 60;
      };
      if (recordingId !== undefined && detail?.recording) {
        const linked = detail.eventKey ?? meetingStore.eventOfMeeting(recordingId)?.key ?? meetingStore.recordingEvent(recordingId) ?? null;
        const recording = { ...detail.recording, eventKey: linked };
        meetingStore.rememberRecording(recording);
        const group = groups.groupOf(recordingId, recording);
        if (eventKey !== undefined && !group?.events.some(row => row.key === eventKey)) {
          refuse("invalid", "Запись относится к другому событию календаря.");
        }
        return saveDraft(draft, "meeting", new Date(recording.recordingStartedAt).toISOString(),
          chosen(recordedMinutes(recording.durationSec)), recordingId, group ? subjectsOf(group) : [recordingId]);
      }
      if (meetingId !== undefined || !event) refuse("invalid", "Для списания нужна завершённая встреча с записью.");
      const occurrences = known?.events ?? [event];
      if (occurrences.every(row => row.removed)) refuse("conflict", "Встреча снята с календаря.");
      if ((event.endsAt ?? event.startsAt) > now().getTime()) refuse("invalid", "Встреча ещё не закончилась.");
      if (confirmed !== true) refuse("invalid", "Подтвердите длительность встречи без записи.");
      const sourceId = `event:${createHash("sha256").update(event.key).digest("hex")}`;
      return saveDraft(draft, "meeting", new Date(event.startsAt).toISOString(),
        chosen(scheduledMinutes(event.startsAt, event.endsAt)), sourceId, known ? subjectsOf(known) : [event.key]);
    },
    "time.submit": async ({ id }, { experimental_signal }) => {
      const current = get(id);
      if (current.state !== "draft") return current;
      const { target, seconds, startedAt, comment } = current;
      const valid = uniqueTarget(resolve, { day: dateOf(startedAt), taskId: target.taskId }, target.projectId, target.contractId);
      if (!valid || valid.contractId !== target.contractId ||
          (valid.jira ? !matchesIssue(target.jira, valid.jira) : target.jira !== null)) {
        refuse("conflict", "Привязка задачи к проекту, договору или Jira изменилась.");
      }
      if (seconds === null) refuse("invalid", "Укажите длительность списания.");
      if (!target.jira) {
        const updated: Entry = { ...current, state: "submitted" };
        return store.update(updated, "draft") ? updated : get(id);
      }

      // Reserve before crossing the network. A restart after the reservation
      // leaves an unknown entry, and any subsequent action only reads Jira.
      const pending: Entry = { ...current, state: "unknown" };
      if (!store.update(pending, "draft")) return get(id);
      let result: unknown;
      try {
        result = await jira.submit({ id, jira: target.jira, startedAt, seconds, comment }, experimental_signal);
      } catch {
        return get(id);
      }
      return finalize(pending, result);
    },
    "time.recover": async ({ id }, { experimental_signal }) => {
      const current = get(id);
      if (current.state !== "unknown" || !current.target.jira) return current;
      const day = dateOf(current.startedAt);
      const issues = remoteWorklog.array().parse(await jira.list({ from: day, through: day }, experimental_signal));
      const issue = current.target.jira;
      const candidates = new Map(issues.filter(row => row.correlationId === id && matchesIssue(issue, row))
        .map(row => [row.remoteId, row]));
      if (candidates.size > 1) refuse("conflict", "В Jira найдено несколько списаний с этим идентификатором.");
      const candidate = candidates.values().next().value;
      return candidate ? finalize(current, candidate) : get(id);
    },
    "time.assign": async (input, { experimental_signal }) => {
      const { instance, issueKey, remoteId, taskId, projectId, contractId, day } = input;
      const issue = { instance, issueKey };
      const window = { from: day, through: day };
      const archive = importedIn(window).find(row => row.instance === instance &&
        row.issue_key === issueKey && row.remote_id === remoteId);
      const { positions } = await reconcileJira(jira, window, archive ? [{ instance, remoteId }] : [], [], experimental_signal);
      const position = positions.get(worklogKey(instance, remoteId));
      if (position?.status === "unknown" || position?.status === "unchecked") {
        refuse("conflict", "Списание не подтверждено Jira.");
      }
      const found = position?.status === "current"
        ? matchesIssue(issue, position.worklog) && dateOf(position.worklog.startedAt) === day
        : position?.status === "unconfigured" && archive;
      if (!found) refuse("not_found", "Списание Jira за указанную дату не найдено.");
      if (store.remote(instance, remoteId)) refuse("conflict", "Списание уже связано с записью Ledger.");
      const candidates = matchingTargets(resolve, { day, taskId, jira: issue }, projectId, contractId);
      if (!contractId && candidates.length > 1) refuse("invalid", "Выберите договор для списания.");
      if (candidates.length !== 1) {
        refuse(contractId ? "invalid" : "conflict", "Для списания нет однозначной связи с указанным проектом и договором.");
      }
      const [target] = candidates;
      store.assign(instance, remoteId, target);
      return target;
    },
    "time.calendar": async ({ view, anchor }, { experimental_signal }) => {
      const window = calendarWindow(view, anchor ?? civilDay(now(), timeZone));
      const imports = importedIn(window).flatMap(row => row.seconds
        ? [{ instance: row.instance, remoteId: row.remote_id, issueKey: row.issue_key, day: row.day, seconds: row.seconds }]
        : []);
      const locals = store.all();
      const linked = locals.flatMap(row => {
        const day = dateOf(row.startedAt);
        return row.target.jira && row.remoteId && day >= window.from && day <= window.through
          ? [{ instance: row.target.jira.instance, remoteId: row.remoteId }]
          : [];
      });
      const { positions, listUnavailable, incomplete } = await reconcileJira(jira, window, imports, linked, experimental_signal);
      const live = [...positions.values()].flatMap(position => position.status === "current" ? [position.worklog] : []);
      const rows = new Map<string, CalendarEntry>();
      const byId = new Map(locals.map(row => [row.id, row]));
      const recognized = new Set<string>();
      const correlations = new Map<string, Set<string>>();
      for (const row of live) {
        if (!row.correlationId) continue;
        const keys = correlations.get(row.correlationId) ?? new Set<string>();
        keys.add(worklogKey(row.instance, row.remoteId));
        correlations.set(row.correlationId, keys);
      }
      const localLinks = new Map(locals.flatMap(row => row.target.jira && row.remoteId
        ? [[worklogKey(row.target.jira.instance, row.remoteId), row] as const] : []));
      function external(
        origin: "jira" | "mactower", instance: string, issueKey: string, remoteId: string,
        day: string, seconds: number | null, startedAt: string | null, correlationId: string | null,
      ) {
        const key = worklogKey(instance, remoteId);
        const issue = { instance, issueKey };
        const assignment = store.assignment(instance, remoteId);
        const linked = localLinks.get(key);
        const pending = correlationId ? byId.get(correlationId) : undefined;
        const needsRecovery = pending?.state === "unknown" && matchesIssue(pending.target.jira, issue);
        const recoverable = needsRecovery && correlations.get(pending.id)?.size === 1;
        if (recoverable) recognized.add(pending.id);
        const binding = linked?.target ?? (recoverable ? pending.target : assignment);
        const target = binding?.contractId === null ? null : uniqueTarget(
          resolve, { day, jira: issue, taskId: binding?.taskId }, binding?.projectId, binding?.contractId,
        );
        const assignmentTargets = !target && !linked && !recoverable && seconds !== null
          ? matchingTargets(resolve, { day, jira: issue }) : [];
        rows.set(key, {
          day, startedAt, seconds, origin, state: recoverable || seconds === null ? "unknown" : "submitted", target, localId: linked?.id ?? (recoverable ? pending.id : null),
          remoteId, jira: issue, needsReview: !target || needsRecovery || seconds === null,
          ...(assignmentTargets.length ? { assignmentTargets } : {}),
        });
      }
      for (const row of imports) {
        const key = worklogKey(row.instance, row.remoteId);
        const position = positions.get(key);
        if (position?.status === "unconfigured" && !localLinks.has(key)) {
          external("mactower", row.instance, row.issueKey, row.remoteId, row.day, row.seconds, null, null);
        } else if (position?.status === "unknown") {
          external("mactower", row.instance, row.issueKey, row.remoteId, row.day, null, null, null);
        }
      }
      for (const row of live) {
        const day = dateOf(row.startedAt);
        if (day >= window.from && day <= window.through) {
          external("jira", row.instance, row.issueKey, row.remoteId, day, row.seconds, row.startedAt, row.correlationId);
        }
      }

      const result = [...rows.values()];
      let hasUnconfirmedJira = listUnavailable || [...positions.values()].some(position =>
        position.status === "unknown" || position.status === "unchecked");
      for (const row of locals) {
        const issue = row.target.jira;
        const key = issue && row.remoteId ? worklogKey(issue.instance, row.remoteId) : null;
        if (recognized.has(row.id)) continue;
        const day = dateOf(row.startedAt);
        if (day < window.from || day > window.through) continue;
        if (key) {
          if (positions.get(key)?.status === "unconfigured") {
            hasUnconfirmedJira = true;
            if (issue) incomplete?.add(issue.instance);
          }
          continue;
        }
        const target = uniqueTarget(resolve, { day, taskId: row.target.taskId, jira: issue ?? undefined },
          row.target.projectId, row.target.contractId);
        result.push({
          day, startedAt: row.startedAt, seconds: row.seconds, origin: "ledger",
          state: row.state, target, localId: row.id, remoteId: row.remoteId, jira: issue,
          needsReview: !target || row.state !== "submitted",
        });
      }
      const summary = summarizeCalendar(window, result);
      return { ...summary, jiraComplete: !hasUnconfirmedJira, readyToClose: summary.readyToClose && !hasUnconfirmedJira,
        ...(hasUnconfirmedJira && incomplete ? { jiraIncomplete: [...incomplete].sort() } : {}) };
    },
  });
}
