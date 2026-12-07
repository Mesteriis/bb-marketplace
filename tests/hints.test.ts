import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountHints} from '../hints';
const wait = () => new Promise(r=>setTimeout(r,750));
function setup(enabled=true) {
 const dom=new JSDOM('<div data-app-composer><button aria-label="Start voice input" title="Original"></button></div>');
 Object.defineProperty(dom.window.HTMLElement.prototype,'getClientRects',{value(){return [{}];}});
 const doc=dom.window.document;
 const dispose=mountHints(doc,async()=>({generalSettings:{showKeyboardHints:enabled}}));
 return {dom,doc,dispose};
}
test('no browser tooltip, compact modifier badges, release and restoration',async()=>{
 const f=setup();const button=f.doc.querySelector('button')!;
 assert.equal(button.hasAttribute('title'),false);
 f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Control',ctrlKey:true}));
 assert.equal(f.doc.querySelectorAll('[data-dictation-hint]').length,0);await wait();
 assert.equal(f.doc.querySelector('[data-dictation-hint]')!.textContent,'Space');
 assert.ok(f.doc.querySelector('[data-dictation-hint]')!.classList.contains('bg-state-hover'));
 assert.ok(f.doc.querySelector('[data-dictation-hint]')!.classList.contains('opacity-60'));
 f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keyup',{key:'Control'}));
 assert.equal(f.doc.querySelectorAll('[data-dictation-hint]').length,0);
 f.dispose();assert.equal(button.title,'Original');assert.equal(button.hasAttribute('aria-keyshortcuts'),false);f.dom.window.close();
});
test('BB showKeyboardHints=false suppresses badges',async()=>{
 const f=setup(false);
 f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Control',ctrlKey:true}));await wait();
 assert.equal(f.doc.querySelectorAll('[data-dictation-hint]').length,0);f.dispose();f.dom.window.close();
});

test('augments only linked native tooltip and restores its original text',async()=>{
 const f=setup();const b=f.doc.querySelector('button')!;
 const tooltip=f.doc.createElement('div');tooltip.dataset.side='top';
 tooltip.append('Start voice input · Right-click for voice preferences');
 const accessible=f.doc.createElement('span');accessible.id='voice-tooltip';accessible.setAttribute('role','tooltip');accessible.textContent=tooltip.textContent;
 tooltip.append(accessible);f.doc.body.append(tooltip);b.setAttribute('aria-describedby','voice-tooltip');
 await new Promise(r=>setTimeout(r,20));
 assert.match(tooltip.firstChild!.textContent!,/Hold Space/);assert.match(accessible.textContent!,/Right-click/);
 assert.equal(f.doc.querySelectorAll('[role=tooltip]').length,1);assert.equal(b.hasAttribute('title'),false);
 f.dispose();assert.equal(tooltip.firstChild!.textContent,'Start voice input · Right-click for voice preferences');
 assert.equal(accessible.textContent,'Start voice input · Right-click for voice preferences');
 assert.equal(tooltip.style.whiteSpace,'');f.dom.window.close();
});

test('unrelated UI updates and typing do not measure voice buttons', async () => {
 const f = setup();
 await f.dom.window.Promise.resolve();
 const button = f.doc.querySelector('button')!;
 let measurements = 0;
 Object.defineProperty(button, 'getClientRects', { value() { measurements++; return [{}]; } });
 try {
  const timeline = f.doc.createElement('main');
  timeline.append(f.doc.createElement('button'));
  f.doc.body.prepend(timeline);
  const editor = f.doc.createElement('textarea');
  button.before(editor);
  editor.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  editor.dispatchEvent(new f.dom.window.KeyboardEvent('keyup', { key: 'a', bubbles: true }));
  f.doc.dispatchEvent(new f.dom.window.Event('scroll'));
  await f.dom.window.Promise.resolve();
  assert.equal(measurements, 0);
 } finally {
  f.dispose();
  f.dom.window.close();
 }
});

test('updates hints for new composers, changed buttons and late tooltip portals', async () => {
 const f = setup();
 try {
  const panel = f.doc.createElement('section');
  panel.innerHTML = '<div data-app-composer><button aria-label="Cancel recording"></button></div>';
  f.doc.body.append(panel);
  const button = panel.querySelector('button')!;
  await f.dom.window.Promise.resolve();
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'Escape');

  button.setAttribute('aria-label', 'Start voice input');
  button.setAttribute('aria-describedby', 'late-voice-tooltip');
  await f.dom.window.Promise.resolve();
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'Space');

  const portal = f.doc.createElement('div');
  portal.innerHTML = '<div data-side="top">Start voice input · Right-click for voice preferences<span id="late-voice-tooltip" role="tooltip">Start voice input · Right-click for voice preferences</span></div>';
  f.doc.body.append(portal);
  await f.dom.window.Promise.resolve();
  assert.match(portal.textContent!, /Hold Space to dictate/);

  button.disabled = true;
  await f.dom.window.Promise.resolve();
  assert.equal(button.hasAttribute('aria-keyshortcuts'), false);

  panel.remove();
  portal.remove();
  await f.dom.window.Promise.resolve();
  assert.equal(portal.querySelector('[role=tooltip]')!.textContent, 'Start voice input · Right-click for voice preferences');
 } finally {
  f.dispose();
  f.dom.window.close();
 }
});
