// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CalendarPage } from './calendar-page';
afterEach(cleanup);
const c={source:'google' as const,accountId:'a',calendarId:'c',name:'Работа',canRead:true,canWrite:true};
const event={provider:'google' as const,accountId:'a',calendarId:'c',id:'one',recurringEventId:'series',originalStart:'2025-01-09T10:00:00Z',title:'Встреча',start:'2025-01-09T10:00:00Z',end:'2025-01-09T11:00:00Z',allDay:false,version:'v1',canEditEvent:true,canAddGuests:true,canRemoveGuests:true};
it('блокирует ввод и сохранение пока master не загружен, сохраняя возможность отмены и переключения',async()=>{
 let finish!:(value:typeof event)=>void;const update=vi.fn();render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2025,0,9)} onUpdate={update} onGetSeries={()=>new Promise(r=>{finish=r;})}/>);
 fireEvent.click(screen.getByRole('button',{name:/Встреча/}));fireEvent.click(screen.getByRole('button',{name:'Изменить'}));fireEvent.change(screen.getByLabelText('Изменить'),{target:{value:'series'}});
 expect(screen.getByLabelText('Название').matches(':disabled')).toBe(true);expect(screen.getByLabelText('Гости через запятую').matches(':disabled')).toBe(true);expect(screen.getByRole('button',{name:'Сохранить'}).matches(':disabled')).toBe(true);expect(screen.getByLabelText('Изменить').matches(':disabled')).toBe(false);expect(screen.getByRole('button',{name:'Отмена'}).matches(':disabled')).toBe(false);
 await act(async()=>finish({...event,id:'series',recurringEventId:undefined as never,version:'master'}));expect(screen.getByLabelText('Название').matches(':disabled')).toBe(false);
});
it('после ошибки загрузки остаётся только переключение области или отмена',async()=>{
 render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2025,0,9)} onUpdate={vi.fn()} onGetSeries={async()=>{throw Error('offline');}}/>);fireEvent.click(screen.getByRole('button',{name:/Встреча/}));fireEvent.click(screen.getByRole('button',{name:'Изменить'}));fireEvent.change(screen.getByLabelText('Изменить'),{target:{value:'series'}});await screen.findByText(/offline/);expect(screen.getByLabelText('Название').matches(':disabled')).toBe(true);fireEvent.change(screen.getByLabelText('Изменить'),{target:{value:'occurrence'}});expect(screen.getByLabelText('Название').matches(':disabled')).toBe(false);
});
