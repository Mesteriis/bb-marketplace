#!/usr/bin/env python3
"""Generates stand.html: a static approximation of BB's input area, built from the markup
in BB's own bundles (composer action row, "+" dropdown, "…" overflow). Run: python3 stand/build.py"""
import os, re
HERE = os.path.dirname(os.path.abspath(__file__))
def svg(name):
    s = open(f'{HERE}/icons/{name}.svg').read()
    s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
    s = re.sub(r'<svg[^>]*>', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" class="size-4">', s, 1)
    return s.strip()
def btn(icon, label, text=None, badge=None):
    inner = svg(icon) + (f'<span>{text}</span>' if text else '') + (f'<span class="absolute badge">{badge}</span>' if badge else '')
    return f'<button type="button" class="ibtn" aria-label="{label}">{inner}</button>'
def group(pid, place, *actions):
    items = ''.join(f'<div data-plugin-composer-action class="act">{a}</div>' for a in actions)
    return f'<div data-plugin-composer-action-plugin="{pid}" data-plugin-composer-action-placement="{place}" class="{"contents" if place == "inline" else "ogrp"}">{items}</div>'
# The owner's set: three inline plugins; two extra groups only to exercise the "…" menu.
inline_g = [('makosh-treadchat', btn('circle-help', 'Pending questions', badge='1')),
            ('secrets-guard', btn('lock', 'Secrets')),
            ('prompt-shaper', btn('message-square', 'Drafts'))]
extra_g = [('ai-usage', btn('gauge', 'Speed', text='83 tok/s')), ('skills', btn('zap', 'Skills', text='Skills 210'))]
inline = ''.join(group(p, 'inline', a) for p, a in inline_g)
over = ''.join(group(p, 'overflow', a) for p, a in extra_g)
def item(icon, label, hint=''):
    d = f' aria-description="{hint}"' if hint else ''
    return f'<div role="menuitem" tabindex="-1"{d}>{svg(icon)}{label}</div>'
plus_menu = ('<div role="menu" aria-label="Prompt actions" data-state="open" class="dd">'
    + item('image', 'Attach files') + '<div role="separator"></div>'
    + item('zap', 'Skills', 'Insert a skill') + item('list-checks', 'Plan', 'Plan before editing') + item('circle-plus', 'Goal', 'Keep going until done') + '</div>')
sec = lambda label, icon, body: f'<section aria-label="{label}" class="banner">{svg(icon)}{body}</section>'
shelf = (sec('Uncommitted changes', 'file-diff', '<span class="v">Uncommitted</span><span class="m">· 1 file,</span><span class="add">+6</span><span class="del">−1</span><span class="grow"></span><span class="m">Merge base</span><span>main</span>' + svg('chevron-down'))
    + sec('Active child threads', 'users', '<span class="v">Active child threads</span><span class="m">2 running</span><span class="grow"></span>' + svg('chevron-down'))
    + sec('Background commands', 'list-checks', '<span class="v">Background commands</span><span class="m">1 running</span><span class="grow"></span>' + svg('chevron-down')))
dots = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" class="size-4"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>'
html = f'''<!doctype html><html lang="en" data-mc="on" data-mc-off=""><head><meta charset="utf-8"><title>Makosh Composer stand</title>
<link rel="stylesheet" href="stand.css"><link rel="stylesheet" href="../app.css"></head>
<body><div class="chat"><p>Сборка готова, осталось решить, что публиковать.</p></div>
<div data-app-composer class="col">
<div class="grid" id="shelf">{shelf}</div>
<div data-follow-up-composer>
<form data-promptbox>
 <div data-promptbox-main><div data-promptbox-editor-content class="ph">Ask for a follow-up. @ to mention files, folders, sections, or threads</div></div>
 <div data-promptbox-action-row class="relative flex flex-row flex-wrap items-center gap-3 pb-2 pl-3.5 pr-[13px] pt-1.5">
  <div data-promptbox-standard-actions class="left"><button type="button" id="plus" class="ibtn" aria-label="Prompt actions">{svg('plus')}</button><button type="button" class="model"><span class="spark"></span>Opus 5.5 <span class="sub">Средняя</span>{svg('chevron-down')}</button></div>
  <div data-promptbox-standard-actions class="right">{inline}
   <button type="button" id="more" class="ibtn" aria-label="More plugin actions" data-state="closed">{dots}</button>
   <button type="button" class="ibtn" aria-label="Start voice input">{svg('mic')}</button>
   <div data-promptbox-submit-group><button type="button" data-promptbox-submit-action aria-label="Send">{svg('send')}</button></div></div>
 </div>
</form>
<div data-follow-up-composer-footer class="foot">
 <div class="fl"><button type="button" data-promptbox-project-control>{svg('folder')}bb-marketplace</button><button type="button">{svg('folder-git')}Worktree</button><button type="button" id="branch">{svg('git-branch')}feature/genui</button></div>
 <div class="fr"><span data-mc-speed style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-size:12.5px;color:var(--muted-foreground);opacity:.7">{svg("zap").replace('width="16" height="16"','width="13" height="13"')}83 tok/s</span><button type="button">Автоматическая проверка{svg('chevron-down')}</button><button type="button">{svg('circle-dashed')}33%</button></div>
</div></div>
<div class="popper" id="popper-more" data-radix-popper-content-wrapper><div data-plugin-composer-action-overflow aria-label="More plugin actions" data-state="open" class="pop"><div class="flex-col">{over}</div></div></div>
<div class="popper" id="popper-plus" data-radix-popper-content-wrapper>{plus_menu}</div>
</div>
<script>
const [theme,state='plain',flag]=location.hash.slice(1).split(',');
document.documentElement.dataset.theme=theme||'dark';
if(flag==='off')document.documentElement.removeAttribute('data-mc');
const shelf=document.getElementById('shelf');
if(state!=='shelf3') [...shelf.children].slice(2).forEach(n=>n.remove());
if(state==='longbranch') document.getElementById('branch').lastChild.textContent='feature/composer-1-thr_rx8w6acqs7-very-long-branch-name-that-keeps-going';
const place=(btnId,popId,align)=>{{const b=document.getElementById(btnId),p=document.getElementById(popId);b.dataset.state='open';
  requestAnimationFrame(()=>{{const r=b.getBoundingClientRect(),m=p.firstElementChild;
  p.style.cssText=`position:fixed;top:${{r.top-6-m.offsetHeight}}px;left:${{align==='end'?r.right-m.offsetWidth:r.left}}px;--radix-popper-transform-origin:${{align==='end'?'90%':'10%'}} 100%`;}});}};
if(state==='plus'){{place('plus','popper-plus','start');document.getElementById('popper-more').remove();document.getElementById('more').remove();}}
else if(state==='menu'){{place('more','popper-more','end');document.getElementById('popper-plus').remove();}}
else {{['popper-more','popper-plus','more'].forEach(i=>document.getElementById(i).remove());}}
</script></body></html>'''
open(f'{HERE}/stand.html', 'w').write(html)
