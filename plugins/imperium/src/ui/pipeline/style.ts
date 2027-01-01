import { focusStyle } from "./focus-style.ts";
import { columnsStyle } from "./columns-style.ts";
export const style = `
[data-pane=board]:has(.ip) [data-part=heading] h2{position:absolute;clip-path:inset(100%);height:1px}
[data-pane=board]:has(.ip) [data-part=content], [data-part=section]:not([hidden]):has(.ip){display:flex;flex-direction:column;min-height:0;flex:1}
.ip{--blue:var(--timeline-accent);--green:var(--success-foreground,var(--success));--gold:var(--warning-text,var(--attention));--purple:color-mix(in oklch,var(--blue),var(--destructive-text) 43%);--glass:color-mix(in srgb,var(--card) 76%,transparent);display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;container-type:inline-size;gap:14px;padding:14px 18px;font:14px/1.45 system-ui;color:var(--foreground);background:radial-gradient(ellipse at 38% 0%,color-mix(in srgb,var(--blue) 8%,transparent),transparent 66%);overflow:auto;overflow-wrap:anywhere}
[data-pane=board]:has(.if-view) [data-part=heading]:has(h2:only-child){padding:0}
.ip:has(.if-view){padding:0 8px 12px}
.ip *{box-sizing:border-box}
.ip :is(button,input,select,textarea,summary){font:inherit;color:inherit;background:var(--glass);border-radius:8px;border:1px solid var(--border);padding:.55em .85em;min-width:0;max-width:100%}
.ip :is(button,summary){cursor:pointer}
.ip button:disabled{opacity:.6;cursor:default}
.ip button:enabled:hover,.ip summary:hover{background:var(--accent)}
.ip :focus-visible{outline:2px solid var(--ring);outline-offset:-2px}
.ip h2{font-size:1.55em;letter-spacing:-.04em}
.ip h3{font-size:1.04em}
.ip small,.ip div.ip-row{display:block;color:var(--muted-foreground);font-size:.92em}
.ip .ip-primary,.ip .ip-primary:enabled:hover{background:var(--primary);color:var(--primary-foreground);font-weight:600}
.ip .ip-bar,.ip .ip-actions,.ip .ip-line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.ip .ip-bar>:first-child{margin-right:auto}
.ip .ip-bar>.ip-progress{margin-right:0}
.ip .ip-bar>small{margin-left:auto}
.ip em{display:inline-block;font:600 .9em/1.4 system-ui;padding:.2em .5em;border-radius:6px;color:var(--blue);background:color-mix(in srgb,currentColor 11%,transparent)}
.ip :is([data-state=rework],[data-state=paused],[data-state=waiting_owner]){color:var(--gold)}
.ip :is([data-state=review],[data-state=checking]){color:var(--purple)}
.ip :is([data-state=accepted],[data-state=done]){color:var(--green)}
.ip .ip-usage{min-width:0}
.ip .ip-usage summary{overflow-wrap:anywhere}
.ip .ip-usage summary>small,.ip .ip-usage-counts>small{display:inline}
.ip .ip-usage-content{display:grid;min-width:0;gap:.55em;padding:.6em .85em}
.ip .ip-usage-content :is(ul,ol){padding-inline-start:1.35em}
.ip .ip-usage-content li{padding-block:.25em;overflow-wrap:anywhere}
.ip .ip-usage-content li>button{margin-block:.25em}
.ip .ip-usage-content li>p{white-space:pre-wrap}
.ip .ip-progress{display:flex;gap:.45em;flex-wrap:wrap;align-items:center;font-weight:600}
.ip progress{width:9em;height:6px;max-width:100%;accent-color:var(--green);appearance:none}
.ip progress::-webkit-progress-bar{background:var(--muted);border-radius:5px}
.ip progress::-webkit-progress-value{background:var(--green);border-radius:5px}
.ip>section,.ip-stages{border-radius:14px;background:var(--glass);border:1px solid var(--border);backdrop-filter:blur(16px);min-width:0;padding:1em}
.ip .ip-row{display:grid!important;grid-template-columns:2fr 1.15fr 1fr 1.15fr 1.2fr;gap:1em;align-items:center;flex:1;text-align:left;border:none;background:none;padding:1.5em .7em}
.ip .ip-line{border-top:1px solid var(--border)}
.ip [draggable=true] .ip-row{cursor:grab}
.ip .ip-table{min-height:10em}
.ip .ip-stages{display:flex;padding:.6em;overflow:auto;flex:none}
.ip .ip-stages button{overflow-wrap:normal;background:none;display:flex;flex:1;align-items:center;text-align:left;gap:.65em;border:none;min-width:13em;opacity:1}
.ip .ip-stages strong{border-radius:50%;border:1px solid var(--border);display:grid;place-items:center;flex:none;width:2em;height:2em}
.ip .ip-stages [data-state=current]{color:var(--blue);background:color-mix(in srgb,currentColor 10%,transparent)}
.ip-lane{--tone:var(--gold);display:flex;flex-direction:column;gap:.75em;padding:.65em;min-height:0}
.ip-lane h3{padding:.35em}
.ip-lane h3 span,.ip-card em{float:right}
.ip-scroll{overflow:auto;min-height:0;flex:1;scrollbar-width:thin}
.ip-scroll>p{text-align:center;padding:2em 0;color:var(--muted-foreground)}
.ip-card,.ip-wait{border-radius:10px;background:var(--background);border:1px solid var(--border);margin-bottom:.55em}
.ip .ip-card>button{width:100%;text-align:left;display:grid;gap:.45em;border:none;background:transparent;padding:.8em}
.ip .ip-card>button:hover{background:var(--accent)}
.ip .ip-card em{font-size:.91em}
.ip .ip-wait{padding:.75em;color:var(--gold)}
.ip-project-check{color:var(--foreground);margin-block:.75em}
.ip-project-check b[data-outcome]{color:var(--gold)}
.ip-project-check b[data-outcome=pass]{color:var(--green)}
.ip-project-check b[data-outcome=fail]{color:var(--destructive-text)}
.ip-project-check dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:.75em;margin:.55em 0 0}
.ip-project-check dt{color:var(--muted-foreground)}
.ip-project-check dd{margin:0;min-width:0}
.ip-project-check pre{color:var(--foreground);font:.94em/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:12em;margin:.25em 0 0;padding:.6em .75em;background:var(--muted);border:1px solid var(--border);border-radius:8px}
.ip-findings ul{list-style:none;padding:0;margin:.45em 0}
.ip-findings li{display:grid;gap:.35em;padding:.6em 0}
.ip-findings li+li{border-top:1px solid var(--border)}
.ip-findings header{display:flex;align-items:baseline;gap:.3em .65em;flex-wrap:wrap}
.ip-findings details{color:var(--muted-foreground)}
.ip-findings details em{color:inherit}
.ip-question{min-width:0;overflow-wrap:anywhere}
.ip-question-text,.ip-question legend{white-space:pre-wrap}
.ip-question fieldset{border:0;padding:0;min-width:0;margin:0 0 .65em}
.ip-question :is(label,small){display:block}
.ip-question textarea{box-sizing:border-box;width:100%;resize:vertical}
.ip .ip-actions{color:var(--foreground);position:relative}
.ip .ip-actions details>div{max-width:90vw;position:absolute;right:0;display:grid;min-width:14em;background:var(--background);box-shadow:0 6px 24px #0002;padding:8px;z-index:16}
.ip dialog[data-part=decision]{width:min(640px,95vw)}
.ip dialog :is(label,[data-part=field]){display:grid;gap:.4em}
.ip dialog p{white-space:pre-wrap}
.ip [role=alert]{color:var(--gold)}
@container (max-width:840px){
.ip .ip-row{grid-template-columns:1fr 1fr;gap:.5em;flex-basis:100%}
.ip div.ip-row{display:none!important}
.ip .ip-line{padding-bottom:.8em}
.ip .ip-row>:first-child{grid-column:span 2}
}
@container (min-width:1800px){.ip>:is(.ip-columns,.ip-stages,.ip-bar,section){font-size:15px}}

.ip .ip-card{overflow:hidden;margin-bottom:.38em}
.ip .ip-card>button{padding:.52em .75em;min-height:3.75em;align-items:center}
.ip .ip-card>button svg{display:none;width:1.55em;height:1.55em;padding:.16em;color:var(--tone,var(--blue));border-radius:50%;background:color-mix(in srgb,currentColor 12%,transparent)}
.ip .ip-card>button svg[data-state=review]{color:var(--purple)}
.ip .ip-card>button svg[data-state=rework]{color:var(--gold)}
.ip .ip-card:not(.if-ticket,:hover,:focus-within,[data-fresh],:has(dialog[open],[data-state=waiting_owner]))>button{grid-template-columns:1.6em minmax(0,1fr);gap:.65em}
.ip .ip-card:not(.if-ticket,:hover,:focus-within,[data-fresh],:has(dialog[open],[data-state=waiting_owner]))>button svg{display:block}
.ip .ip-card:not(.if-ticket,:hover,:focus-within,[data-fresh],:has(dialog[open],[data-state=waiting_owner])) :is(small:not([data-slot]),.ip-wait){display:none}
.ip .ip-card:not(.if-ticket,:hover,:focus-within,[data-fresh],:has(dialog[open],[data-state=waiting_owner]))>button b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;line-height:1.35;max-height:2.7em;font-weight:550}
.ip .ip-card small[data-slot]{grid-column:1/-1;order:1;color:var(--muted-foreground)}
.ip .ip-card[data-flight=""],.ip .ip-card[data-selected=true]{box-shadow:0 12px 30px #0003;border-color:var(--blue)}

.ip .ip-card:has([data-state=waiting_owner]){border-left:3px solid var(--gold)}
.ip .ip-scroll{overflow-anchor:none}
@media(prefers-reduced-motion:no-preference){.ip .ip-card:not([data-flight]){transition:background .16s,border-color .16s}}
.ip .ip-command summary{display:flex;align-items:center;gap:.55em;padding:.5em .65em;list-style:none}
.ip .ip-command summary:before{content:"";width:.4em;height:.4em;border:solid currentColor;border-width:1.5px 1.5px 0 0;transform:rotate(45deg);flex:none}
.ip .ip-command details[open] > summary:before,.ip .ip-command[open] > summary:before{transform:rotate(135deg)}
.ip .ip-command code{font: .94em/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0}
.ip .ip-command [role=img]{flex:none;margin-left:auto;color:var(--destructive-text)}
.ip .ip-command [data-passed=true]{color:var(--green)}
.ip .ip-command [data-warning=true]{color:var(--gold)}
.ip .ip-command svg{display:block;width:1.25em;height:1.25em}
.ip .ip-command .ip-result-label{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.ip .ip-command small{margin-block:.45em}
.ip .ip-command pre{white-space:pre-wrap;overflow-wrap:anywhere}
.ip .ip-command .ip-check-title{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2em .7em;min-width:0}
.ip .ip-command .ip-check-title small{margin:0;color:var(--muted-foreground)}
.ip .ip-command summary:focus-visible{border-radius:.25em}
.ip .ip-check-failures{padding-inline-start:1.9em;overflow-wrap:anywhere}
.ip .ip-check-failures li{margin-block:.45em}
.ip .ip-check-failures pre{margin:.25em 0 .65em}
.ip .ip-check-tail{margin-block-start:.5em}

${columnsStyle}
${focusStyle}
`;
