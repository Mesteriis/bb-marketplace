export const focusStyle = `
.ip .if-search{display:flex;align-items:center;position:relative}
.ip .if-search svg{position:absolute;left:.7em;color:var(--muted-foreground);pointer-events:none}
.ip .if-search input{padding-left:2.5em}
.ip :is(.if-filter,.if-area){position:relative;max-width:100%;min-width:0}
.ip :is(.if-filter,.if-area) summary{list-style:none;display:flex;align-items:center;gap:.6em}
.ip :is(.if-filter,.if-area) summary span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ip :is(.if-filter,.if-area)>div{position:absolute;top:105%;z-index:20;right:0;width:max-content;max-width:min(23em,87cqw);min-width:100%;padding:.4em;display:grid;background:var(--background);border:1px solid var(--border);border-radius:.7em;max-height:45vh;overflow:auto}
.ip :is(.if-filter,.if-area) button{text-align:left;border:none}
.ip :is(.if-filter,.if-area) button[aria-pressed=true]{background:var(--accent)}
@container(max-width:760px){.ip .if-filter>div{left:0;right:auto}}
.ip .if-head{flex-wrap:wrap}
.if-head button[aria-expanded=false] svg:last-child{transform:rotate(-90deg)}
.ip .if-view .ip-idea .if-start{padding:.37em .6em;border:0;background:none;color:color-mix(in oklch,var(--timeline-accent) 78%,var(--foreground));font-weight:600}
.ip .if-view em{justify-self:start;width:fit-content}
.ip .if-view button[data-flight]{display:flex;align-items:center;gap:.6em;overflow:hidden;text-align:left;white-space:nowrap}
.ip .if-view button[data-flight] span{overflow:hidden;text-overflow:ellipsis}

.ip:has(.if-view){padding:0;background:var(--background);gap:0;--gold:var(--warning-text,var(--attention));--green:var(--success-foreground,var(--success));--purple:color-mix(in oklch,var(--timeline-accent),var(--destructive-text) 43%)}
.ip .if-view{--gap:clamp(12px,1.15cqw,15px);--edge:clamp(16px,2.2cqw,28px);--soft:color-mix(in srgb,var(--foreground) 72%,var(--background));--line:color-mix(in srgb,var(--border) 76%,transparent);font-size:clamp(13px,1.04cqw,15px);display:flex;flex-direction:column;flex:1;min-width:0;padding:0 var(--edge) var(--edge)}
.if-view svg{display:inline-block;width:1.2em;height:1.2em;flex:none;vertical-align:middle}
.if-view button{background:transparent;font-weight:550;transition:background .18s,border-color .18s}
.if-view .if-top,.if-view .if-tools,.if-view .if-tabs,.if-view .if-head,.if-view .if-banner,.if-view .if-track h3,.if-view .if-banner button,.if-view .if-head button,.if-view .if-tabs button{display:flex;align-items:center;gap:.65em}
.if-top,.if-tools{flex-wrap:wrap}
.if-first,.if-view>p{margin-block:12px}
.if-first{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:12px;padding:2em 1em;border:1px dashed var(--border);border-radius:1em}
.ip .if-first .ip-add{width:auto;margin:0}
.if-top{margin-inline:calc(-1 * var(--edge));padding:1em var(--edge);border-bottom:1px solid var(--line)}
.if-top strong{font-size:1.25em;letter-spacing:-.03em}
.if-top>svg{color:var(--primary);width:1.9em;height:1.9em}
.if-top .if-letter{border-radius:.4em;background:var(--primary);color:var(--primary-foreground);font-weight:700;padding:.1em .45em;margin-left:.5em}
.if-view .if-search{margin-left:auto;max-width:14em}
.if-view .if-search input{width:7em;transition:width .22s}
.if-view .if-search input:focus{width:14em}
.if-view .if-tools{padding-block:8px 14px}
.if-view h2{font-size:2em;font-weight:600;letter-spacing:-.045em;margin-right:.85em}
.if-view .if-tabs{gap:0;padding:.22em;background:color-mix(in srgb,var(--foreground) 4%,transparent);border:1px solid var(--line);border-radius:.7em}
.if-tabs button{border:0;color:var(--soft);padding:.43em .92em;background:none}
.if-tabs button[aria-pressed=true],.if-rows button[aria-pressed=true]{background:var(--accent);color:var(--foreground)}
.if-view .if-filter{margin-left:auto;max-width:20em}
.if-work{display:grid;grid-template-columns:minmax(0,1fr);gap:1.4em;flex:1}
.if-work[data-inspect=true]{grid-template-columns:minmax(0,1fr) minmax(19em,27%)}
.if-main{min-width:0;display:flex;flex-direction:column}
.if-band{display:grid;grid-template-rows:0fr;transition:grid-template-rows .32s ease-out}
.if-band[data-open=true]{grid-template-rows:1fr}
.if-band>div{overflow:hidden}
.ip .if-banner[hidden]{display:none}
.ip [data-paused=true]{color:var(--muted-foreground);background:color-mix(in srgb,var(--muted) 55%,var(--background))}
.ip .ip-card[data-paused=true]>button{color:var(--muted-foreground)}
.ip .ip-card[data-paused=true]>button span[role=img] svg{display:block;color:var(--muted-foreground);background:none}
.ip .if-rows button[data-paused=true]{color:var(--muted-foreground)}
.if-pauses{background:color-mix(in srgb,var(--foreground) 4%,var(--background));border:1px solid var(--border);border-radius:.7em}
.if-band[data-open=true]+.if-pauses{margin-top:12px}
.if-pause-row{display:flex;align-items:center;gap:.65em;padding:.8em 1em;color:var(--muted-foreground)}
.if-pause-row+.if-pause-row{border-top:1px solid var(--border)}
.if-pause-row span{min-width:0}
.if-pause-row b{color:var(--foreground);font-weight:550}
.if-pause-row button:last-child{margin-left:auto;color:var(--foreground);flex:none;background:var(--accent)}
.if-pause-row button[aria-expanded]{padding:.16em .5em;white-space:nowrap;flex:none}
.if-pause-row button[aria-expanded=true] svg{transform:rotate(180deg)}
.ip .if-limit,.ip .if-rows button span .if-limit,.ip .if-card>button>small.if-limit{display:block;max-width:100%;min-width:0;padding:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ip .if-card>button{grid-template-columns:minmax(0,1fr)}
.ip .ip-card .if-pause-mark{display:inline-flex;vertical-align:middle}
.ip .if-rows .if-pause-mark{flex:none;display:flex}
.if-view .if-card>.if-pause-mark{position:absolute;top:.94em;right:2.6em;display:flex;pointer-events:none}
.if-view svg[data-state=pause]{width:1em;height:1em;stroke-width:3.6}
.ip .if-card>button>small{padding-right:2.7em;min-width:0;white-space:nowrap;overflow:hidden}
.ip .if-detail .ip-actions{gap:.3em}
.ip .if-detail .ip-actions button{padding:.55em .42em;font-size:.89em}
.ip .if-rows button span :is(small,em){display:block;white-space:normal}
.if-banner{flex-wrap:wrap;padding:.8em 1em;color:var(--gold);background:color-mix(in srgb,var(--attention) 9%,transparent);border:1px solid color-mix(in srgb,var(--attention) 30%,transparent);border-radius:.7em}
.if-banner b{font-size:1.08em;color:var(--foreground)}
.if-banner>span{color:var(--muted-foreground)}
.if-banner button:first-child{background:none;border:none;padding:.2em 1.25em .2em 0;opacity:1;border-radius:0;border-right:1px solid var(--border);margin-right:.5em}
.if-banner button:last-child{margin-left:auto;background:color-mix(in srgb,var(--attention) 9%,transparent)}
.if-count{display:inline-block;font:600 .85em/1.5 system-ui;color:var(--muted-foreground);padding:0 .45em;background:var(--muted);border-radius:.4em}
.if-flow{min-height:23em;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:var(--gap);padding-block:2.4em 1.55em;flex:1}
.if-view .if-flow:not(:has(.if-card)){min-height:0;flex:none;padding-block:1em 1.5em}
.if-track:not(:has(.if-card)):after{content:"";display:block;height:6.5em;border:1px dashed color-mix(in srgb,var(--border) 68%,transparent);border-radius:.8em}
.if-track{min-width:0;position:relative}
.if-track h3{font-size:1.09em;white-space:nowrap;letter-spacing:-.025em;margin-bottom:1em}
.if-track h3 i{flex:1;position:relative;height:1px;color:color-mix(in srgb,var(--border) 66%,var(--muted-foreground));background:currentColor}
.if-track:not(:last-child) i:after{content:"";position:absolute;right:0;top:-.16em;height:.32em;width:.32em;transform:rotate(45deg);border-top:1px solid currentColor;border-right:1px solid currentColor}
.if-card,.if-detail{border-radius:.8em;border:1px solid var(--border);background:color-mix(in srgb,var(--timeline-accent) 6%,color-mix(in srgb,var(--foreground) 4%,var(--background)))}
.if-card{position:relative;margin-bottom:.75em;box-shadow:0 2px 6px color-mix(in srgb,var(--background) 50%,transparent)}
.if-card[data-selected=true]{border-color:var(--timeline-accent)}
.ip .if-card>button{display:grid;gap:.92em;width:100%;text-align:left;background:none;border:0;padding:1.06em}
.ip .if-card small{display:flex;gap:.5em;align-items:center;color:var(--soft);padding-right:1.2em}
.if-card b{font-size:1.14em;font-weight:600;letter-spacing:-.02em}
.if-card details{position:absolute;top:.7em;right:.45em;color:var(--soft)}
.if-card summary{list-style:none;padding:.35em;border:none;background:none;letter-spacing:.08em;font-size:.8em}
.if-card details>div{position:absolute;right:0;width:13em;z-index:5;display:grid;padding:.4em;background:var(--background);border:1px solid var(--border);border-radius:.6em}
.if-expand{padding:0 1em 1em}
.if-bottom{display:grid;grid-template-columns:1fr 1.48fr 1.32fr;border-top:1px solid var(--border);padding-top:2em}
.if-bin{min-width:0;padding:0 1.7em}
.if-bin:first-child{padding-left:0}
.if-bin:last-child{padding-right:0}
.if-bin+.if-bin{border-left:1px solid var(--line)}
.if-head{margin-bottom:1em;min-height:2.15em}
.ip .if-head>button:first-child{flex:1 0 auto;white-space:nowrap;background:none;border:0;padding:0;font-size:1.1em}
.if-head button svg:last-child{margin-left:auto;color:var(--soft)}
.ip .if-head .ip-add{width:auto;padding:.22em .72em;margin:0;border-style:solid}
.if-work[data-inspect=true] .if-bin:not(:first-child){container:inspector-list / inline-size}
.if-work[data-inspect=true] .if-rows{display:grid;--cols:1}
@container inspector-list (width >= calc(300px + 1em)){.if-work[data-inspect=true] .if-rows{--cols:2}}
@container inspector-list (width >= calc(450px + 2em)){.if-work[data-inspect=true] .if-rows{--cols:3}}
.if-rows{--cols:2;display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));grid-template-rows:repeat(max(1,round(up,var(--items) / var(--cols),1)),auto);grid-auto-flow:column;gap:0 1em}
@container(min-width:1900px){
  .if-flow{flex:none}
  .if-work[data-inspect=false] .if-rows{--cols:3}
  .if-work[data-inspect=true]{grid-template-columns:minmax(0,1fr) 29%}
}
@container(min-width:2520px){
  .if-work[data-inspect=false] .if-rows{--cols:4}
  .if-work[data-inspect=false] .if-track{--tracks:2}
  .if-track:has(.if-card+.if-card){display:grid;grid-template-columns:repeat(var(--tracks,1),minmax(0,1fr));column-gap:.75em;align-content:start;align-items:start}
}
@container(min-width:3300px){
  .if-work[data-inspect=true] .if-track{--tracks:2}
}
.if-track h3{grid-column:1/-1}
.ip .if-rows button,.ip .if-bin .ip-idea{display:flex;gap:.6em;align-items:center;padding:.5em 0;background:none;color:var(--foreground);text-align:left;border:none;margin:0;font-size:.96em}
.ip .if-rows button:hover{background:var(--accent)}
.if-rows button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ip .if-bin .ip-idea{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.3em .6em;border-bottom:1px solid var(--line);padding:.78em 0;border-radius:0}
.ip .if-bin .ip-idea>button:first-child,.ip .if-bin .ip-idea>.if-prompt{grid-column:1/-1;text-align:left}
.ip .if-bin .ip-idea>small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ip .if-bin .ip-idea>.if-start{justify-self:end;white-space:nowrap}
.if-bin .ip-idea b{font-weight:550}
.ip .if-view .ip-idea .if-start:is(:hover,:focus-visible){background:color-mix(in srgb,var(--timeline-accent) 15%,transparent)}
.ip .if-prompt{min-width:0;width:100%;flex-basis:100%;padding-block:.6em}
.ip .if-source{display:flex;align-items:center;gap:.55em;flex-wrap:wrap}
.ip :is(.ip-idea,.ip-line) .if-source span{display:none}
.ip .if-source span{color:var(--muted-foreground)}
.ip .if-source button{margin-left:auto;font-size:.94em;background:none;border:0;color:var(--blue);padding:.25em 0}
.ip .if-request{max-height:40vh;overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;cursor:text;line-height:1.55;background:var(--glass);border:1px solid var(--border);border-radius:8px;padding:.75em .9em;margin:.55em 0 1em}
.ip .if-prompt [role=status]{color:var(--gold);margin-block:.5em}
.ip .ip-actions:has(.if-prompt){flex:1 0 100%;min-width:0}
.ip .ip-line .if-prompt,.ip .ip-actions .if-prompt{max-width:70ch}
.ip .if-prompt textarea{display:block;width:100%;margin-block:.45em;field-sizing:content;min-height:calc(3lh + 1.1em + 2px);max-height:calc(8lh + 1.1em + 2px);overflow-y:auto;resize:none}
.ip .if-prompt button{margin-right:.3em}
.if-detail{position:sticky;top:1em;align-self:start;max-height:80vh;overflow:auto;padding:1.25em;display:grid;gap:1em;min-width:0}
.if-detail h3{font-size:1.45em}
.if-detail section{border-top:1px solid var(--border);padding-top:1em}
.if-detail :is(pre,p){white-space:pre-wrap;overflow-wrap:anywhere;min-width:0}
.if-detail>*{min-width:0}
.if-work[data-inspect=true] .if-flow{font-size:.89em;gap:.7em}
.if-work[data-inspect=true] .if-bottom{grid-template-columns:1fr 1fr 1fr}

@container(max-width:1100px){.if-flow,.if-work[data-inspect=true] .if-flow{display:flex;overflow-x:auto}.if-track{min-width:14em}.if-rows{display:flex;flex-direction:column}}
@container(max-width:760px){.if-view .if-tools{padding-block:1em}.if-view h2{font-size:1.45em}.if-view .if-tabs button{padding:.45em}.if-view .if-filter{margin-left:0}.if-bottom,.if-work[data-inspect=true] .if-bottom,.if-work[data-inspect=true]{grid-template-columns:minmax(0,1fr)}.if-bin{padding:1em 0}.if-bin+.if-bin{border:0;border-top:1px solid var(--border)}.if-detail{grid-row:1;position:static;max-height:45vh}.if-flow{padding-block:1em}.if-view .if-search{margin-left:0}}
.if-view{isolation:isolate;position:relative}
.if-view .if-top>svg{color:var(--primary)}
.if-view .if-card>button>small svg{color:inherit}
.if-view .if-work[data-inspect=true] .if-flow{flex:none}
.if-view .if-work[data-inspect=true] .if-main{justify-content:flex-start}
@keyframes if-enter{from{opacity:.15;translate:0 6px}}
@keyframes if-roll{from{opacity:.2;transform:translateY(-.35em)}}
@keyframes if-glint{0%,100%{opacity:.05}50%{opacity:.65}}
@media(prefers-reduced-motion:no-preference){
.if-view:not([data-rest]) .if-track{animation:if-enter .2s ease-out backwards}
.if-track:nth-child(2){animation-delay:25ms!important}
.if-track:nth-child(3){animation-delay:50ms!important}
.if-track:nth-child(4){animation-delay:75ms!important}
.if-track:nth-child(5){animation-delay:100ms!important}
.if-view:not([data-rest]) .if-count{animation:if-roll .22s ease-out}
.if-view:not([data-rest]) .if-card:not([data-paused=true]):before{content:"";position:absolute;inset:0 8% auto;height:1px;background:linear-gradient(90deg,transparent,var(--timeline-accent),transparent);animation:if-glint 3.2s ease-in-out infinite;pointer-events:none}
.if-view:not([data-rest]) .if-card:after{content:"";position:absolute;inset:-1px;border-radius:inherit;pointer-events:none;opacity:0;box-shadow:0 .55em 1.4em color-mix(in srgb,var(--foreground) 9%,transparent),inset 0 1px var(--timeline-accent);transition:opacity .24s}
.if-view .if-card:hover:after{opacity:1;transform:translateY(-2px)}
.if-view:not([data-rest]) .if-flow{isolation:isolate}
.if-view:not([data-rest]) .if-track:before,.if-view:not([data-rest]):before{content:"";position:absolute;pointer-events:none;z-index:-1;transition:transform .32s ease-out}
.if-view:not([data-rest]):before{inset:0 1% 35%;background:radial-gradient(ellipse at 30% 20%,color-mix(in srgb,var(--timeline-accent) 4%,transparent),transparent 65%);transform:translate(var(--dx,0),var(--dy,0))}
.if-view:not([data-rest]) .if-track:before{inset:0 0 auto;height:13em;background:radial-gradient(ellipse,color-mix(in srgb,var(--timeline-accent) 6%,transparent),transparent 72%);transform:translate(calc(-.65 * var(--dx,0px)),calc(-.7 * var(--dy,0px)))}
}
.if-view[data-rest] *{animation:none!important;transition:none!important}
@media(prefers-reduced-motion:reduce){.if-view *{animation:none!important;transition:none!important}}
`;
