// The board lives inside a resizable BB pane. Scale by the pane, not by the window behind it.
export const BOARD_STYLE = `
[data-testid="imperium-root"]:has([data-testid="board"]) > [data-part=header] { font-size:14px; padding:.65em 12px; }
[data-pane=board]:has([data-testid="board"]) [data-part=heading] h2 { font-size:16px; letter-spacing:-.035em; }
[data-part=section]:not([hidden]):has([data-testid=board]),
[data-testid=board], [data-testid=board] [data-part=surface], [data-testid=board] [data-part=board-scroll],
[data-testid=board] [data-part=wide], [data-testid=board] [data-part=single] {
  display:flex; flex-direction:column; flex:1 0 auto; min-width:0;
}
[data-testid=board] [data-part=single] > [data-part=columns] { flex:1; }
[data-part=first-action] { flex:1; display:grid; place-items:center; padding:1em; }
[data-part=first-action] [data-part=create] { max-width:100%; flex-direction:column; }
[data-part=first-action] [data-part=create] [data-part=window] { position:static; width:min(420px,100%); }
[data-testid=board] [data-part=first-action] button[data-first], [data-testid=board] [data-part=first-action] [data-part=create] > button {
  background:var(--primary); color:var(--primary-foreground); font:inherit; font-weight:600; padding:.8em 1.4em;
  border-radius:.8em; cursor:pointer; border:1px solid var(--border);
}
[data-testid="board"] {
  --glass: color-mix(in oklab, var(--card, var(--background)) 85%, transparent);
  --edge: color-mix(in oklab, var(--border) 60%, transparent);
  --unit: 14px;
  --space: .6em;
  font-size: var(--unit);
  background: radial-gradient(ellipse at 75% 0, color-mix(in oklab, var(--timeline-accent, var(--primary)) 6%, transparent), transparent 70%);
  line-height: 1.4;
  container: imperium-board / inline-size;
}
[data-testid="board"] [data-part="filters"] { margin-bottom: var(--space); }
[data-testid="board"] [data-part=filters] > details:not([open]) { width: fit-content; }
@container imperium-board (min-width: 400px) {
  [data-testid="board"] [data-part=filters] { display:grid; grid-template-columns: minmax(0,1fr) auto; gap:.6em; align-items:center; }
  [data-testid="board"] [data-part=filters] > :is(details[open], [data-part=chips]) { grid-column:1/-1; }
  [data-testid="board"] [data-part=filters]:has(details[open]) > [data-part=bar] { grid-column:1/-1; }
}
[data-testid="board"] [data-part=bar] input[type=search] { flex:1 1 135px; }
[data-testid="board"] [data-part=bar] input[type=search]:focus { outline-color:var(--timeline-accent, var(--ring)); }
[data-testid="board"] [data-part="bar"] :is(select, input, button) {
  min-height: 2.45em; border-radius: .6em; background: var(--glass); padding-inline: .8em; max-width: 100%;
}
[data-testid="board"] [data-part=filters] details > label { display:flex; gap:.6em; flex-wrap:wrap; align-items:center; margin-bottom:.55em; min-width:0; color:var(--muted-foreground); }
[data-testid="board"] [data-part="bar"] button[aria-pressed=true] { background: var(--muted); }
[data-testid="board"] [data-part="filters"] summary { width: fit-content; color: var(--muted-foreground); }
[data-testid="board"] [data-part="columns"] { display:flex; align-items:stretch; gap:8px; }
[data-testid="board"] [data-column] {
  --tone: var(--muted-foreground);
  flex: 1 1 0; min-width: 0; padding: 0 var(--space) var(--space);
  border: 1px solid var(--edge); border-radius: .95em;
  background: color-mix(in oklab, var(--foreground) 4%, transparent);
}
[data-testid="board"] [data-column=waiting] {
  --tone: var(--warning-text, var(--attention, var(--primary)));
  background: color-mix(in oklab, var(--tone) 9%, transparent);
  border-color: color-mix(in oklab, var(--tone) 27%, transparent);
}
[data-testid="board"] [data-column=waiting]:not(:has(article)) {
  background:color-mix(in oklab, var(--tone) 3%, transparent);
  border-color:color-mix(in oklab, var(--tone) 18%, transparent);
}
[data-testid="board"] [data-column=active] { --tone: var(--timeline-accent, var(--primary)); }
[data-testid="board"] [data-column=accepted] { --tone: var(--success-foreground, var(--success, var(--primary))); }
[data-testid="board"] [data-part=lane-title] {
  position: sticky; top: 0; z-index: 1; display:flex; align-items:center; gap: .55em;
  padding: .9em .35em; border-radius: .65em; backdrop-filter: blur(18px);
}
[data-testid="board"] [data-part=lane-title] :is(h3,h4) { font-size:1.08em; letter-spacing:-.02em; margin:0; font-weight:600; }
[data-testid="board"] [data-part=lane-title] span {
  border-radius: 2em; font-size: .9em; padding: .05em .55em; background: var(--glass); font-variant-numeric: tabular-nums;
}
[data-testid="board"] [data-part=lane-title]::before, [data-testid="board"] [data-part=label]::before {
  content:""; display:inline-block; flex:none; width:.82em; block-size:.82em; border:.13em solid var(--tone); border-radius:50%;
}
[data-testid="board"] [data-column=new] [data-part=lane-title]::before { border-style:dashed; }
[data-testid="board"] [data-column=active] [data-part=lane-title]::before { border-right-color:transparent; }
[data-testid="board"] [data-column=accepted] [data-part=lane-title]::before { background:var(--tone); box-shadow:inset 0 0 0 .16em var(--background); }
[data-testid="board"] [data-part=card-actions] { display:flex; flex-wrap:wrap; gap:.3em; align-items:baseline; }
[data-testid="board"] [data-part=card-actions] > button { border-color:transparent; color:var(--muted-foreground); font-size:.93em; }
[data-testid="board"] [data-part=slot] + [data-part=slot] { margin-top:var(--space); }
[data-testid="board"] article {
  scroll-margin-top: 60px; scroll-margin-block-start:4em; scroll-margin-bottom:var(--space);
  display:flex; flex-direction:column; align-items:flex-start; min-height:14em;
  padding:.9em; border:1px solid var(--edge); border-radius:.78em; background:var(--glass);
  box-shadow:0 .2em .6em color-mix(in oklab, var(--foreground) 3%, transparent);
  backdrop-filter:blur(14px); cursor:pointer; box-sizing:border-box; overflow-wrap:anywhere;
}
[data-testid="board"] article > * { max-width:100%; }
[data-testid="board"] article:has([role=menu]) { z-index:4; }
[data-testid="board"] article:is(:hover,[aria-current=true]) { border-color:var(--tone); }
[data-testid="board"] article[aria-current=true] { box-shadow:inset 0 0 0 1px var(--tone); }
[data-testid="board"] article [data-part=menu-host] { top:.55em; right:.6em; }
[data-testid="board"] article [data-part=menu-button] { font-size:1.2em; min-width:1.8em; min-height:1.8em; }
[data-testid="board"] article [role=menu] { max-width:min(16em, 205px); font-size:clamp(14px, .92em, 18px); }
[data-testid="board"] [data-part=project-tag] {
  max-width:calc(100% - 3em); background:var(--accent, var(--muted)); padding:.2em .55em; border-radius:.5em; font-size:.86em;
}
[data-testid="board"] [data-part=title] { font-size:1.09em; font-weight:600; letter-spacing:-.015em; margin:.6em 0 .2em; line-height:1.25; }
[data-testid="board"] [data-part=context] { padding:0; margin-bottom:1.25em; }
[data-testid="board"] [data-part=status] { margin-top:auto; align-items:center; gap:.3em; font-size:.9em; }
[data-testid="board"] [data-part=label] {
  display:inline-flex; align-items:center; gap:.45em; padding:.2em .55em; border-radius:2em;
  color:color-mix(in oklab, var(--tone) 68%, var(--foreground));
  background:color-mix(in oklab, var(--tone) 12%, transparent);
}
[data-testid="board"] [data-part=label]::before { width:.5em; block-size:.5em; background:var(--tone); border:0; }
[data-testid="board"] [data-part=card-info] { width:100%; font-size:.91em; margin-top:.6em; padding-top:.35em; border-top:1px solid var(--edge); }
[data-testid="board"] article [data-part=step] {
  background:color-mix(in oklab, var(--tone) 16%, transparent); color:var(--foreground);
  border-color:transparent; padding:.35em .75em; border-radius:.6em;
}
[data-testid="board"] button:enabled { cursor:pointer; }
[data-testid="board"] button:enabled:not([aria-disabled=true]):hover { background:var(--muted); }
@container imperium-board (max-width: 983px) {
  [data-testid="board"] [data-part="board-scroll"] { overflow-x:auto; scroll-snap-type:x proximity; padding-bottom:var(--space); }
  [data-testid="board"] [data-part=reports] { left:0; }
  [data-testid="board"] [data-column] { scroll-snap-align:start; }
  [data-testid="board"] [data-part=wide]:has([role=menu]) { padding-bottom:16em; }
}
@container imperium-board (min-width: 984px) and (max-width: 1479px) {
  [data-testid="board"] [data-extra=true] { overflow-x:auto; }
  [data-testid="board"] [data-extra=true] [data-part=reports] { left:0; }
}
@container imperium-board (min-width: 1600px) {
  [data-testid="board"] [data-part=columns] { gap:var(--space); }
}
@keyframes imperium-rise { from { opacity:.3; transform:translateY(.45em); } }
@keyframes imperium-turn { to { transform:rotate(360deg); } }
@keyframes imperium-glow { 50% { box-shadow:0 0 0 .35em color-mix(in oklab, var(--tone) 22%, transparent); } }
@media (prefers-reduced-motion:no-preference) {
  [data-testid="board"] article { animation:imperium-rise .22s ease-out; transition:border-color .15s, transform .15s; }
  [data-testid="board"] article:hover { transform:translateY(-2px); }
  [data-testid="board"] button:active { transform:scale(.97); }
  [data-testid="board"] [data-column=active]:has(article) [data-part=lane-title]::before { animation:imperium-turn 3s linear infinite; }
  [data-testid="board"] [data-column=waiting] [data-part=label]::before { animation:imperium-glow 1.3s ease-in-out 2; }
}
`;
