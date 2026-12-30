export const ganttStyle = `
.ip .ig{overflow:auto;flex:1;min-height:250px;border:1px solid var(--border);border-radius:14px;background:var(--glass);font-size:clamp(13px,1.05cqw,15px)}
.ig-axis,.ig-rows,.ig-track{position:relative}
.ig-track{display:block;height:100%}
.ig-axis{position:sticky;top:0;z-index:4;height:40px;line-height:40px;background:var(--background);color:var(--muted-foreground);font-size:13px;border-bottom:1px solid var(--border)}
.ig-axis :is(span,strong){position:absolute;white-space:nowrap}
.ig-axis strong{color:var(--blue)}
.ig-axis b,.ig-label{position:sticky;left:0;z-index:2;display:inline-block;background:var(--background);padding-inline:12px;border-right:1px solid var(--border)}
.ip button.ig-row{display:flex;width:100%;border:0;border-bottom:1px solid var(--border);border-radius:0;padding:0;text-align:left;align-items:center}
.ip .ig-label{height:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;align-content:center;font-weight:550}
.ip .ig-label:has(.ig-slot){line-height:1.1}
.ip .ig-slot{display:block;color:var(--muted-foreground);font-size:.9em;font-weight:400}
.ip .ig-label small{display:inline-block;width:3em;font-weight:400}
.ip .ig-row[aria-pressed=true],.ip .ig-row[aria-pressed=true] .ig-label,.ip .ip-bar button[aria-pressed=true]{background:color-mix(in srgb,var(--blue) 14%,var(--background));color:var(--blue)}
.ig-rows{isolation:isolate}
.ig-rows svg{clip-path:inset(0 0 0 var(--ig-offset,0px));position:absolute;top:0;pointer-events:none}
.ig-bar,.ig-delay{position:absolute;top:20%;height:60%;border-radius:5px}
.ig-delay{border-bottom:1px dashed var(--muted-foreground);top:50%;height:0}
.ig-bar{overflow:hidden;color:var(--blue);background:color-mix(in srgb,currentColor 20%,transparent);text-align:center;align-content:center;font-size:.88em;white-space:nowrap}
.ig-bar[data-empty=true]{background:var(--background);color:var(--muted-foreground)}
.ig-bar[data-future=true]{border:1px dashed currentColor;background:none;color:var(--muted-foreground)}
.ig-bar i{position:absolute;top:0;height:100%;background:color-mix(in srgb,currentColor 26%,transparent);border-left:2px solid currentColor}

.ig-bar b{position:relative}
.ip .ig-rows .ig-row:focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
@container(max-width:640px){.ip:has(.ig) .ip-bar:has(progress)>span:not(.ip-progress){display:none}.ip .ig{min-height:320px}}
`;
