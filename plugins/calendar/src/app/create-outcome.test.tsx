// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CalendarPage } from './calendar-page';
afterEach(cleanup);
const c={source:'google' as const,accountId:'a',calendarId:'c',name:'Работа',canRead:true,canWrite:true};
function open(create:any){render(<CalendarPage calendars={[c]} initialDate={new Date(2025,0,9)} onCreate={create}/>);fireEvent.click(screen.getByRole('button',{name:'+ Событие'}));fireEvent.change(screen.getByLabelText('Название'),{target:{value:'План'}});fireEvent.change(screen.getByLabelText('Гости через запятую'),{target:{value:'bad'}});}
it('подтверждённый отказ позволяет изменить гостей и безопасно повторить с новым ключом',async()=>{
 const create=vi.fn().mockResolvedValueOnce({status:'rejected',reason:'invalid'}).mockResolvedValueOnce({status:'created'});open(create);fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));expect(await within(screen.getByRole('dialog',{name:'Редактор события'})).findByText(/Проверьте поля/)).toBeTruthy();expect(screen.getByLabelText('Гости через запятую').matches(':disabled')).toBe(false);expect(screen.getByRole('button',{name:'Отмена'}).matches(':disabled')).toBe(false);fireEvent.change(screen.getByLabelText('Гости через запятую'),{target:{value:'good@example.test'}});fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));await vi.waitFor(()=>expect(create).toHaveBeenCalledTimes(2));expect(create.mock.calls[0][1].idempotencyKey).not.toBe(create.mock.calls[1][1].idempotencyKey);await vi.waitFor(()=>expect(screen.queryByRole('dialog',{name:'Редактор события'})).toBeNull());
});
it('неизвестный исход сохраняет неизменный черновик и ключ',async()=>{
 const create=vi.fn().mockResolvedValueOnce({status:'uncertain'}).mockResolvedValueOnce({status:'created'});open(create);fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));expect(await screen.findByRole('button',{name:'Повторить исходный запрос'})).toBeTruthy();expect(screen.getByLabelText('Гости через запятую').matches(':disabled')).toBe(true);fireEvent.click(screen.getByRole('button',{name:'Повторить исходный запрос'}));await vi.waitFor(()=>expect(create).toHaveBeenCalledTimes(2));expect(create.mock.calls[1][1]).toEqual(create.mock.calls[0][1]);
});
