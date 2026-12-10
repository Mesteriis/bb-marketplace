// @vitest-environment jsdom
import React from 'react';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CalendarPage } from './src/app/calendar-page';
vi.mock('./src/adapters/bb/google-auth.ts',()=>({createGoogleAuth:()=>({vaultToken:async()=>({accessToken:'fixture',expiresAt:Date.now()+3600000}),mailToken:async()=>null,checkMailGrant:async()=>true})}));
vi.mock('./src/adapters/bb/google-sign-in.ts',()=>({createGoogleSignIn:()=>({dispose:async()=>{}})}));
import plugin from './server';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const calendar={source:'google' as const,accountId:'a',calendarId:'c',name:'Работа',canRead:true,canWrite:true};
async function setup(post:'invalid'|'uncertain'|'success') {
 const db=new DatabaseSync(':memory:');const kv=new Map<string,unknown>();let contract:any;let handlers:Record<string,(i:any,c:any)=>Promise<any>>={};
 const settings={get:async()=>({googleAccountId:'a',googleAuthSource:'vault',meetingCalendar:'',firstRun:false,macEnabled:false}),onChange:vi.fn(),experimental_set:vi.fn()};
 const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{
  if(url.includes('/users/me/calendarList')) return new Response(JSON.stringify({items:[{id:'c',summary:'Работа',accessRole:'owner'}]}),{status:200});
  if(init?.method==='POST') {if(post==='uncertain') throw Error('network'); if(post==='invalid') return new Response(null,{status:400}); const payload=JSON.parse(String(init.body));return new Response(JSON.stringify({...payload,etag:'v1'}),{status:200});}
  return new Response(null,{status:post==='uncertain'?503:404});
 });vi.stubGlobal('fetch',fetcher);
 const bb={settings:{define:()=>settings},storage:{database:()=>db,kv:{get:async(k:string)=>kv.get(k),set:async(k:string,v:unknown)=>{kv.set(k,v);},delete:async(k:string)=>{kv.delete(k);}}},rpc:{register:(c:unknown,h:typeof handlers)=>{contract=c;handlers=h;}},background:{service:vi.fn()},onDispose:vi.fn()};await plugin(bb as never);
 const call=async(input:unknown)=>{const parsed=contract.create.input.parse(input);const result=await handlers.create(parsed,{experimental_caller:{kind:'client'}});return contract.create.output.parse(result);};
 render(<CalendarPage calendars={[calendar]} initialDate={new Date(2025,0,9)} onCreate={(c,d)=>call({calendar:c,draft:d})}/>);
 fireEvent.click(screen.getByRole('button',{name:'+ Событие'}));fireEvent.change(screen.getByLabelText('Название'),{target:{value:'План'}});fireEvent.change(screen.getByLabelText('Гости через запятую'),{target:{value:'bad-address'}});
 return {db,fetcher,kv};
}
it('HTTP 400 и проверенный 404 возвращают rejected и дают исправить форму',async()=>{const {db,fetcher,kv}=await setup('invalid');fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));expect(await screen.findByText(/Проверьте поля/)).toBeTruthy();expect(screen.getByLabelText('Гости через запятую').matches(':disabled')).toBe(false);expect(screen.getByRole('button',{name:'Отмена'}).matches(':disabled')).toBe(false);expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);expect(kv.size).toBe(0);db.close();});
it('сетевая ошибка и недоступный поиск возвращают uncertain и сохраняют журнал',async()=>{const {db,fetcher,kv}=await setup('uncertain');fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));expect(await screen.findByRole('button',{name:'Повторить исходный запрос'})).toBeTruthy();expect(screen.getByLabelText('Гости через запятую').matches(':disabled')).toBe(true);fireEvent.click(screen.getByRole('button',{name:'Повторить исходный запрос'}));await vi.waitFor(()=>expect(fetcher.mock.calls.filter(([url])=>!url.includes('calendarList')).length).toBeGreaterThanOrEqual(3));expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);expect(kv.size).toBe(1);db.close();});
it('успешный ответ возвращает created и закрывает редактор',async()=>{const {db,fetcher}=await setup('success');fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));await vi.waitFor(()=>expect(screen.queryByRole('dialog',{name:'Редактор события'})).toBeNull());expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);db.close();});
