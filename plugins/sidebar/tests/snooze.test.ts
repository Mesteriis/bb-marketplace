import {expect,test} from 'vitest';
import {branchDeadlines} from '../src/core/snooze';
test('срок наследуют все потомки, соседняя ветка остаётся доступной',()=>{
 const rows=[{id:'p',parentThreadId:null},{id:'c',parentThreadId:'p'},{id:'g',parentThreadId:'c'},{id:'other',parentThreadId:null}];
 expect([...branchDeadlines(rows,{p:36000,c:12000})]).toEqual([['p',36000],['c',36000],['g',36000]]);
});
