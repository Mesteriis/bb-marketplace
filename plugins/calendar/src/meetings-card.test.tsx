// @vitest-environment jsdom
import React from "react";
import { DatabaseSync } from "node:sqlite";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createMeetingsIntegration } from "./meetings-integration";
import { createMeetingEventWriter } from "./meetings-calendar-adapter";
import { attachMeetingLinks } from "./meeting-event-links";
import { CalendarPage } from "./app/calendar-page";

afterEach(cleanup);
it("ключ Meetings через SQLite открывает транскрипт нужного события", async () => {
  const db = new DatabaseSync(":memory:");
  const calendar = {source:"google" as const,accountId:"account",calendarId:"cal:one",canRead:true,canWrite:true,name:"Календарь"};
  const event = {provider:"google" as const,accountId:"account",calendarId:"cal:one",id:"event:one",title:"Планирование",start:"2026-01-01T10:00:00Z",end:"2026-01-01T11:00:00Z",allDay:false};
  const record = {id:"mtg_test",title:"Планирование",source:"calendar",platform:"meet",status:"done",calendarEventKey:"gcal:cal:one:event:one",createdAt:1,startedAt:2,recordingStartedAt:2,endedAt:3,durationSec:1,participants:[],summaryMd:null,speakerNames:{},maxDurationMinutes:60};
  const rpc = async ({method}: {method:string}) => method === "meetings.list" ? {meetings:[record],nextBefore:null} : {meeting:record};
  const provider = {kind:"google",getEvent:async()=>event} as never;
  const integration = createMeetingsIntegration({bb:{storage:{database:()=>db},sdk:{plugins:{callRpc:rpc}}} as never,everyMs:1,schedule:()=>()=>{},onError:vi.fn(),chooseCalendar:async()=>null,calendar:createMeetingEventWriter(async()=>[{provider,calendar}])});
  await integration.sync();
  const [linked] = await attachMeetingLinks([event],integration.listLinksForEvent);
  const transcript = vi.fn(async () => [{id:1,speaker:"Спикер",text:"Синтетический текст"}]);
  render(<CalendarPage calendars={[calendar]} events={[linked]} initialDate={new Date(2026,0,1)} onTranscript={transcript}/>);
  fireEvent.click(screen.getByRole("button",{name:/Планирование/}));
  fireEvent.click(screen.getByRole("button",{name:"Показать транскрипт"}));
  expect(await screen.findByText("Синтетический текст")).toBeTruthy();
  expect(transcript).toHaveBeenCalledWith("mtg_test");
  db.close();
});
