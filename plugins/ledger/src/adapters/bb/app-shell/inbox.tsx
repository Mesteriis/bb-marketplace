// «Очередь» of Inbox: what «Требует внимания» of «Обзор» reads plus the meetings' queue of Ledger's month. Reads only;
// a row opens the screen where it is decided. A source the session has no right to is «denied», never an empty zero.
import { useState } from "react";
import { meetingSchemas } from "../../../core/meetings/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { Inbox, type InboxMeetings } from "../../../ui/inbox/index.ts";
import "../../../ui/inbox/inbox.css";
import { waitingMeetings, type InboxGroupId, type InboxSource } from "../../../ui/inbox/model.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { useAttentionSources } from "./attention-sources.ts";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { registrySchema } from "./registry-catalog.ts";

const denied = { status: "denied" } as const;

export function ConnectedInbox({ call, session, navigate, setContext }: LedgerScreenProps) {
  const [group, setGroup] = useState<InboxGroupId>("all");
  const { sources, rights, open } = useAttentionSources({ call, session, navigate, setContext });
  const time = session.scopes.includes("time");
  const { data: queue } = useFinanceData(async (): Promise<InboxMeetings | null> => {
    if (!time) return null;
    // Ledger's month by the registry's time zone; a session without the registry counts it by this device's zone.
    const zone = rights.registry ? registrySchema.parse(await sessionRegistry(session, call)).timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { items, problems } = meetingSchemas["time.meetingQueue"].output.parse(await call("time.meetingQueue", { month: civilDay(new Date(), zone).slice(0, 7) }));
    return { ...waitingMeetings(items), problems };
  });
  const meetings = !time ? denied : queue.status === "ready" ? { status: "ready" as const, value: queue.value! } : queue;
  const all: InboxSource[] = [
    { id: "meetings", data: meetings.status === "ready"
      ? { status: "ready", value: meetings.value.count, ...meetings.value.problems.length ? { partial: true } : {} } : meetings },
    ...sources.map((source): InboxSource => source.id === "reviews" || source.id === "deadlines"
      ? rights.registry ? source : { id: source.id, data: denied }
      : rights.archive ? source : { id: source.id, data: denied }),
  ];
  return <Inbox sources={all} meetings={meetings} group={group} onGroup={setGroup} onOpen={id => {
    if (id !== "meetings") return open(id);
    // «Время и встречи» opens on the meetings' queue, where the time is written.
    setContext(current => ({ ...current, timeTab: "meetings" }));
    navigate("time");
  }} />;
}
