// @vitest-environment jsdom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {CalendarPage} from './calendar-page';
afterEach(cleanup);
const c={source:'google' as const,accountId:'a',calendarId:'c',canRead:true,canWrite:true,name:'Работа'};
const a={provider:'google' as const,accountId:'a',calendarId:'c',id:'a',title:'Первое',start:'2025-01-09T10:00:00Z',end:'2025-01-09T11:00:00Z',allDay:false,canEditEvent:true,canAddGuests:true,canRemoveGuests:true,version:'v1',attendees:[{email:'a@example.test'}]};
const b={...a,id:'b',title:'Второе',version:'v2',attendees:[{email:'b@example.test'}]};
const click=(name:string|RegExp)=>fireEvent.click(screen.getByRole('button',{name}));
it('сохраняет правки в исходное событие при нажатии другой карточки',async()=>{
 const update=vi.fn().mockResolvedValue(undefined);render(<CalendarPage calendars={[c]} events={[a,b]} initialDate={new Date(2025,0,9)} onUpdate={update}/>);
 click(/Первое/);click('Изменить');fireEvent.change(screen.getByLabelText('Название'),{target:{value:'Правка A'}});click(/Второе/);click('Сохранить');
 await vi.waitFor(()=>expect(update).toHaveBeenCalledWith(c,expect.objectContaining({id:'a',version:'v1'}),expect.objectContaining({title:'Правка A'})));expect(update.mock.calls[0][2]).not.toHaveProperty('attendees');
});
it('восстанавливает поля экземпляра при возврате из серии',async()=>{
 const event={...a,recurringEventId:'master',originalStart:a.start};const master={...a,id:'master',start:'2024-12-01T10:00:00Z',end:'2024-12-01T11:00:00Z'};const update=vi.fn().mockResolvedValue(undefined);
 render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2025,0,9)} onUpdate={update} onGetSeries={async()=>master}/>);click(/Первое/);click('Изменить');const selector=screen.getByLabelText('Изменить');fireEvent.change(selector,{target:{value:'series'}});await screen.findByText('Серия: Первое');fireEvent.change(selector,{target:{value:'occurrence'}});click('Сохранить');await vi.waitFor(()=>expect(update).toHaveBeenCalled());expect(update.mock.calls[0][1].id).toBe('a');expect(update.mock.calls[0][2]).not.toHaveProperty('start');expect(update.mock.calls[0][2]).not.toHaveProperty('end');
});
it('отменяет поздний master при обратном переключении',async()=>{
 let finish!:(e:typeof a)=>void;const get=()=>new Promise<typeof a>(r=>{finish=r;});const event={...a,recurringEventId:'master',originalStart:a.start};const update=vi.fn().mockResolvedValue(undefined);
 render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2025,0,9)} onUpdate={update} onGetSeries={get}/>);click(/Первое/);click('Изменить');const selector=screen.getByLabelText('Изменить');fireEvent.change(selector,{target:{value:'series'}});fireEvent.change(selector,{target:{value:'occurrence'}});finish({...a,id:'master',title:'Чужая серия'});await new Promise(r=>setTimeout(r,0));expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('Первое');click('Сохранить');await vi.waitFor(()=>expect(update).toHaveBeenCalled());expect(update.mock.calls[0][1].id).toBe('a');
});
it('создаёт однодневное событие с исключающим концом на следующий день',async()=>{
 const create=vi.fn().mockResolvedValue({status:'created'});render(<CalendarPage calendars={[c]} initialDate={new Date(2025,0,9)} onCreate={create}/>);click('+ Событие');fireEvent.change(screen.getByLabelText('Название'),{target:{value:'Отпуск'}});fireEvent.click(screen.getByLabelText('Весь день'));click('Сохранить');await vi.waitFor(()=>expect(create).toHaveBeenCalledWith(c,expect.objectContaining({start:'2025-01-09',end:'2025-01-10',allDay:true})));
});
it('кнопки подключения доступны после первого запуска',()=>{
 const mac=vi.fn(),google=vi.fn();render(<CalendarPage calendars={[]} firstRun={false} onConnectMac={mac} onConnectGoogle={google}/>);click('Подключить Mac');click('Обновить аккаунты Google из Mail');expect(mac).toHaveBeenCalledOnce();expect(google).toHaveBeenCalledOnce();
});
it('не предлагает изменение и удаление без прав события',()=>{
 const denied={...a,canEditEvent:false,canAddGuests:false,canRemoveGuests:false};render(<CalendarPage calendars={[c]} events={[denied]} initialDate={new Date(2025,0,9)} onUpdate={vi.fn()} onDelete={vi.fn()}/>);click(/Первое/);expect(screen.queryByRole('button',{name:'Изменить'})).toBeNull();expect(screen.queryByRole('button',{name:'Удалить'})).toBeNull();
});
it('разрешает только добавление гостей при частичных правах',async()=>{
 const guest={...a,canEditEvent:false,canAddGuests:true,canRemoveGuests:false};const update=vi.fn().mockResolvedValue(undefined);render(<CalendarPage calendars={[c]} events={[guest]} initialDate={new Date(2025,0,9)} onUpdate={update} onDelete={vi.fn()}/>);click(/Первое/);expect(screen.queryByRole('button',{name:'Удалить'})).toBeNull();click('Изменить');expect((screen.getByLabelText('Название') as HTMLInputElement).disabled).toBe(true);fireEvent.change(screen.getByLabelText('Гости через запятую'),{target:{value:'b@example.test'}});click('Сохранить');expect(await screen.findByText('Нет права удалять гостей')).toBeTruthy();expect(update).not.toHaveBeenCalled();fireEvent.change(screen.getByLabelText('Гости через запятую'),{target:{value:'a@example.test, b@example.test'}});click('Сохранить');await vi.waitFor(()=>expect(update).toHaveBeenCalledOnce());expect(update.mock.calls[0][2]).toMatchObject({attendees:[{email:'a@example.test'},{email:'b@example.test'}]});expect(update.mock.calls[0][2]).not.toHaveProperty('title');
});
it('сохраняет исходную версию даже если карточка обновилась пока редактор открыт',async()=>{
 const mutable={...a};const update=vi.fn().mockResolvedValue(undefined);const {rerender}=render(<CalendarPage calendars={[c]} events={[mutable]} initialDate={new Date(2025,0,9)} onUpdate={update}/>);click(/Первое/);click('Изменить');mutable.version='v2';rerender(<CalendarPage calendars={[c]} events={[mutable]} initialDate={new Date(2025,0,9)} onUpdate={update}/>);fireEvent.change(screen.getByLabelText('Название'),{target:{value:'Правка'}});click('Сохранить');await vi.waitFor(()=>expect(update).toHaveBeenCalled());expect(update.mock.calls[0][1].version).toBe('v1');
});
it('поздняя серия закрытого редактора не меняет редактор другой встречи',async()=>{
 let finish!:(e:typeof a)=>void;const get=()=>new Promise<typeof a>(r=>{finish=r;});const occurrence={...a,recurringEventId:'master',originalStart:a.start};const update=vi.fn().mockResolvedValue(undefined);render(<CalendarPage calendars={[c]} events={[occurrence,b]} initialDate={new Date(2025,0,9)} onUpdate={update} onGetSeries={get}/>);click(/Первое/);click('Изменить');fireEvent.change(screen.getByLabelText('Изменить'),{target:{value:'series'}});click('Отмена');click(/Второе/);click('Изменить');finish({...a,id:'master',title:'Старый master'});await new Promise(r=>setTimeout(r,0));expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('Второе');fireEvent.change(screen.getByLabelText('Название'),{target:{value:'Правка B'}});click('Сохранить');await vi.waitFor(()=>expect(update).toHaveBeenCalled());expect(update.mock.calls[0][1]).toMatchObject({id:'b',version:'v2'});expect(update.mock.calls[0][2]).toMatchObject({title:'Правка B'});
});
it('запрещает редактирование и гостей если права Google неизвестны',()=>{
 const unknown={...a,canEditEvent:undefined,canAddGuests:undefined,canRemoveGuests:undefined};render(<CalendarPage calendars={[c]} events={[unknown]} initialDate={new Date(2025,0,9)} onUpdate={vi.fn()} onDelete={vi.fn()}/>);click(/Первое/);expect(screen.queryByRole('button',{name:'Изменить'})).toBeNull();expect(screen.queryByRole('button',{name:'Удалить'})).toBeNull();
});
it('не принимает пустой all-day интервал после ручного ввода дат',async()=>{
 const create=vi.fn();render(<CalendarPage calendars={[c]} initialDate={new Date(2025,0,9)} onCreate={create}/>);click('+ Событие');fireEvent.change(screen.getByLabelText('Название'),{target:{value:'Отпуск'}});fireEvent.click(screen.getByLabelText('Весь день'));fireEvent.change(screen.getByLabelText('Конец'),{target:{value:'2025-01-09'}});click('Сохранить');expect(await screen.findByText('Укажите название и корректное время окончания')).toBeTruthy();expect(create).not.toHaveBeenCalled();
});
it('не принимает master другой серии или календаря',async()=>{
 const occurrence={...a,recurringEventId:'master',originalStart:a.start};const update=vi.fn().mockResolvedValue(undefined);render(<CalendarPage calendars={[c]} events={[occurrence]} initialDate={new Date(2025,0,9)} onUpdate={update} onGetSeries={async()=>({...a,id:'wrong',version:'other'})}/>);click(/Первое/);click('Изменить');fireEvent.change(screen.getByLabelText('Изменить'),{target:{value:'series'}});expect(await screen.findByText(/Серия не соответствует событию/)).toBeTruthy();click('Сохранить');expect(update).not.toHaveBeenCalled();
});
it('приглашённый без прав не получает кнопку редактирования по ответу Google',async()=>{
 const {createGoogleCalendarProvider}=await import('../adapters/bb/google-calendar');
 const event={id:'e',etag:'v1',summary:'Чужая встреча',start:{dateTime:a.start},end:{dateTime:a.end},organizer:{self:false,email:'organizer@example.test'},guestsCanInviteOthers:false,guestsCanModify:false,attendees:[{email:'a@example.test',self:true}]};
 const fetcher=vi.fn(async()=>new Response(JSON.stringify({items:[event]}),{status:200,headers:{'content-type':'application/json'}}));
 const provider=createGoogleCalendarProvider({accountId:'a',mailToken:async()=>({accessToken:'synthetic',expiresAt:Date.now()+60000}),checkMailGrant:async()=>true,fetch:fetcher});const [result]=await provider.listEvents(c);expect(result).toMatchObject({canEditEvent:false,canAddGuests:false,canRemoveGuests:false});render(<CalendarPage calendars={[c]} events={[result]} initialDate={new Date(2025,0,9)} onUpdate={vi.fn()} onDelete={vi.fn()}/>);click(/Чужая встреча/);expect(screen.queryByRole('button',{name:'Изменить'})).toBeNull();expect(screen.queryByRole('button',{name:'Удалить'})).toBeNull();
});

it("редактирует московскую серию из Мадрида, сохраняя исходный пояс повторов", async () => {
  const occurrence = {...a, recurringEventId:"master", originalStart:a.start};
  const master = {...a, id:"master", timeZone:"Europe/Moscow"};
  const update = vi.fn().mockResolvedValue(undefined);
  render(<CalendarPage calendars={[c]} events={[occurrence]} initialDate={new Date(2025,0,9)} onGetSeries={async()=>master} onUpdate={update} />);
  fireEvent.change(screen.getByLabelText('Часовой пояс'), {target:{value:'Europe/Madrid'}});
  click(/Первое/); click('Изменить');
  fireEvent.change(screen.getByLabelText('Изменить'), {target:{value:'series'}});
  await screen.findByText('Серия: Первое');
  fireEvent.change(screen.getByLabelText('Начало'), {target:{value:'2025-01-09T11:15'}});
  click('Сохранить');
  await vi.waitFor(()=>expect(update).toHaveBeenCalledWith(c, expect.objectContaining({id:"master"}), expect.objectContaining({start:"2025-01-09T10:15:00.000Z", timeZone:"Europe/Moscow"})));
});

it("пропускает событие с отсутствующей датой и показывает остальные", () => {
  render(<CalendarPage calendars={[c]} events={[{...a,start:""},b]} initialDate={new Date(2025,0,9)} />);
  expect(screen.getByRole('button',{name:/Второе/})).toBeTruthy();
});
