// @vitest-environment jsdom
import React from 'react';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
const data=vi.hoisted(()=>{
 const calendar={source:'google',accountId:'g',calendarId:'c',name:'Работа',canRead:true,canWrite:true};
 const event={provider:'google',accountId:'g',calendarId:'c',id:'a',title:'План',start:'2025-01-09T10:00:00Z',end:'2025-01-09T11:00:00Z',allDay:false,canEditEvent:true};
 const macCalendar={source:'eventkit',accountId:'mac',calendarId:'m',name:'Mac',canRead:true,canWrite:true};
 const macEvent={...event,provider:'eventkit',accountId:'mac',calendarId:'m',id:'shared',title:'Серия',originalStart:'2025-01-09T10:00:00Z'};
 return {calendar,event,macCalendar,macEvent};
});
vi.mock('./src/adapters/bb/google-calendar.ts',()=>({createGoogleCalendarProvider:()=>({kind:'google',listCalendars:async()=>[data.calendar],listEvents:async()=>[data.event],getEvent:async()=>data.event})}));
vi.mock('./src/adapters/bb/eventkit-host-bridge.ts',()=>({createEventKitHostBridge:()=>({status:async()=>({authorization:3}),dispose:()=>{}})}));
vi.mock('./src/adapters/bb/eventkit-calendar.ts',()=>({createEventKitCalendarProvider:()=>({kind:'eventkit',listCalendars:async()=>[data.macCalendar],listEvents:async()=>[data.macEvent,{...data.macEvent,originalStart:'2025-01-16T10:00:00Z',start:'2025-01-16T10:00:00Z'}]})}));
import plugin from './server';
import {createSqliteMeetingsStore} from './src/meetings-store';
import {CalendarPage} from './src/app/calendar-page';
afterEach(cleanup);
it.skipIf(process.platform!=='darwin')('Meetings gcal проходит через SQLite и server RPC в карточку, экземпляры Mac разделены',async()=>{
 const db=new DatabaseSync(':memory:');let handlers:Record<string,(i:any,c:any)=>Promise<any>>={};let service: {start(signal:AbortSignal):Promise<void>} | undefined;
 const settings={get:async()=>({googleAccountId:'g',googleAuthSource:'mail',meetingCalendar:'',firstRun:false,macEnabled:true}),onChange:vi.fn(),experimental_set:vi.fn()};
 const meeting={id:'mtg',title:'План',status:'done',source:'calendar',platform:'meet',calendarEventKey:'gcal:c:a',createdAt:1,startedAt:1000,recordingStartedAt:1000,endedAt:2000,durationSec:1,participants:[],summaryMd:null,speakerNames:{},maxDurationMinutes:60,transcriptStatus:'done'};
 const sdk={plugins:{callRpc:vi.fn(async({method}:{method:string})=>method==='meetings.list'?{meetings:[meeting],nextBefore:null}:method==='meetings.get'?{meeting}:method==='meetings.segments'?{segments:[{id:1,start:0,end:1,speakerKey:'s',speaker:'Анна',source:'test',text:'Привет'}],lastId:1,total:1,final:true}:Promise.reject(Error(method)))}};
 const bb={settings:{define:()=>settings},storage:{database:()=>db,kv:{get:async()=>[]}},sdk,rpc:{register:(_c:unknown,h:typeof handlers)=>{handlers=h;}},background:{service:(_n:string,s:typeof service)=>{service=s;}},onDispose:vi.fn(),log:{warn:vi.fn()}};
 await plugin(bb as never);const controller=new AbortController();const running=service!.start(controller.signal);const store=createSqliteMeetingsStore(db as never);await vi.waitFor(async()=>expect(await store.get('mtg')).toMatchObject({eventId:'a',state:'linked'}));
 const ctx={experimental_caller:{kind:'client'}};const google=(await handlers.events({calendar:data.calendar,from:'2025-01-01T00:00:00Z',to:'2025-02-01T00:00:00Z'},ctx)).events;
 expect(google[0].meetingIds).toEqual(['mtg']);render(<CalendarPage calendars={[data.calendar as never]} events={google} initialDate={new Date(2025,0,9)} onTranscript={async(id)=>(await handlers.transcript({id},ctx))}/>);fireEvent.click(screen.getByRole('button',{name:/План/}));fireEvent.click(screen.getByRole('button',{name:'Показать транскрипт'}));expect(await screen.findByText('Привет')).toBeTruthy();
 await store.resolve('mac-meeting',{calendarEventKey:'manual',calendarId:JSON.stringify(['eventkit','mac','m']),eventId:'shared',originalStart:'2025-01-09T10:00:00Z'});const mac=(await handlers.events({calendar:data.macCalendar,from:'2025-01-01T00:00:00Z',to:'2025-02-01T00:00:00Z'},ctx)).events;expect(mac.map((e:{meetingIds:string[]})=>e.meetingIds)).toEqual([['mac-meeting'],[]]);
 controller.abort();await running;db.close();
});
