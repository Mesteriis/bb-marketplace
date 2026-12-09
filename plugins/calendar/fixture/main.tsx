import React from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarPage } from '../src/app/calendar-page';
import './style.css';
const calendar = {source:'google' as const,accountId:'example',calendarId:'work',name:'Работа',canRead:true,canWrite:true};
createRoot(document.getElementById('root')!).render(<CalendarPage calendars={[calendar]} events={[{provider:'google',accountId:'example',calendarId:'work',id:'1',title:'Планирование проекта',start:'2026-12-09T10:00:00',end:'2026-12-09T11:00:00',allDay:false,meetingId:'meeting',attendees:[{email:'example@example.test'}]}]} initialDate={new Date(2026,11,9)} firstRun onConnectMac={()=>{}} onConnectGoogle={()=>{}} onSkip={()=>{}} onMeetingCalendar={()=>{}} onCreate={async()=>{}} onUpdate={async()=>{}} onDelete={async()=>{}} onLink={()=>{}} onTranscript={async()=>[{id:1,speaker:'Анна',text:'Обсудим план проекта.'}]}/>);
