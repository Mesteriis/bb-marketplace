export const columnsStyle = `
.ip .ip-bar .ip-switch{margin-left:auto;margin-right:0;display:flex;justify-content:space-between;align-items:center;gap:6px}
.ip-switch select{display:none}
.ip .ip-switch button{margin-left:auto;color:var(--gold);white-space:nowrap}
.ip [data-state=new]{color:var(--muted-foreground)}
.ip [data-state=commands]{color:color-mix(in oklch,var(--green),var(--blue))}
.ip [data-state=test]{color:color-mix(in oklch,var(--purple),var(--destructive-text))}
.ip [data-state=merging]{color:color-mix(in oklch,var(--blue),var(--purple))}
.ip .if-ticket{background:color-mix(in srgb,var(--timeline-accent) 6%,color-mix(in srgb,var(--foreground) 4%,var(--background)));border-radius:.8em;margin-bottom:.65em}
.ip .if-ticket>button small{display:flex;align-items:center;gap:.4em;color:var(--soft);font-weight:500;min-width:0}
.ip .if-ticket>button small svg{display:block;flex:none;width:1.1em;height:1.1em;padding:0;background:none;color:inherit}
.ip .if-ticket>button b{font-size:1.06em;font-weight:600;letter-spacing:-.02em;overflow-wrap:anywhere}
.ip .if-ticket>button .ip-origin{font-size:.9em;color:var(--muted-foreground)}
.ip .if-ticket>button em{justify-self:start}
.ip-columns{flex:1;min-height:19em;display:flex;overflow:auto;gap:.45em}
.ip .ip-lane{flex:1;min-width:154px;padding:.42em}
.ip .ip-lane[data-column="0"],.ip .ip-lane[data-column="8"]{flex:1.13}
.ip-lane[data-column="0"]{--tone:var(--muted-foreground)}
.ip-lane[data-column="1"]{--tone:var(--muted-foreground)}
.ip-lane[data-column="2"]{--tone:var(--blue)}
.ip-lane[data-column="3"]{--tone:color-mix(in oklch,var(--green),var(--blue))}
.ip-lane[data-column="4"]{--tone:var(--purple)}
.ip-lane[data-column="5"]{--tone:color-mix(in oklch,var(--purple),var(--destructive-text))}
.ip-lane[data-column="6"]{--tone:color-mix(in oklch,var(--blue),var(--purple))}
.ip-lane[data-column="7"]{--tone:var(--green)}
.ip-lane[data-column="8"]{--tone:var(--gold)}
.ip .ip-lane h3{display:flex;align-items:center;font-size:.95em;gap:.32em;padding:.6em .1em;white-space:nowrap}
.ip .ip-lane h3 svg{order:-1;flex:none;color:var(--tone);width:1.24em;height:1.24em}
.ip .ip-lane+.ip-lane{border-left:1px solid var(--border)}
.ip .ip-lane h3 span{font-size:.92em;font-weight:500}
.ip .ip-lane .ip-card>button{grid-template-columns:minmax(0,1fr)}
.ip .ip-lane .ip-card footer{min-width:0;max-width:100%}
@container(min-width:761px){.ip .ip-bar:has(>.ip-switch:only-child:not(:has(button))){display:none}}
.ip .ip-lane h3 span{margin-left:auto;color:var(--tone)}
.ip .ip-card>button{padding:.75em .46em;column-gap:.4em}
.ip .ip-card footer{grid-column:1/-1;color:var(--muted-foreground);font-size:.84em}
.ip .ip-card footer span,.ip .ip-origin{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ip .ip-idea{background:var(--background);border:1px solid var(--border);border-radius:10px;padding:.6em;margin-bottom:.5em;display:grid;grid-template-columns:minmax(0,1fr);gap:.5em}
.ip .ip-idea[draggable=true]{cursor:grab}
.ip .ip-idea>button:first-child{padding:0;text-align:left;background:none;border:none}
.ip .ip-add{width:100%;border-style:dashed;margin-bottom:.6em}
.ip .ip-scroll>p{font-size:.9em;padding:1em .2em}
.ip .ip-lane .ip-wait button{padding:.45em}
.ip .ip-lane .ip-wait p{color:var(--foreground);margin-block:.65em}
.ip .ip-bar select{max-width:min(100%,22em)}
@container(min-width:651px) and (max-width:2399px){
.ip .ip-lane[data-empty=true]{min-width:40px;flex:0 0 40px;align-items:center}
.ip .ip-lane[data-empty=true] h3{writing-mode:vertical-rl;gap:12px}
.ip .ip-lane[data-empty=true] p{display:none}
}
@container(min-width:980px) and (max-width:1550px){
  .ip .ip-columns{gap:0}
  .ip .ip-lane{min-width:0;padding-inline:.32em}
  .ip .ip-lane[data-empty=false]{container:lane / inline-size}
  .ip .ip-lane h3{white-space:normal;line-height:1.25;min-height:3.75em}
  .ip .ip-lane[data-empty=true] h3{white-space:nowrap;min-height:0}
  .ip .ip-lane h3 span{flex:none}
  .ip .ip-lane .ip-scroll{min-width:0}
}
@container lane (width < 135px){
  .ip .ip-lane[data-empty=false] h3{display:block;position:relative;padding:1.9em 0 .25em;letter-spacing:-.02em}
  .ip .ip-lane[data-empty=false] h3 :is(svg,span){position:absolute;top:.3em;left:0}
  .ip .ip-lane[data-empty=false] h3 span{left:auto;right:0}
  .ip .ip-lane .ip-idea{padding:.4em}
  .ip .ip-lane .ip-idea .if-start{padding-inline:.25em}
}
@container(max-width:1550px){.ip .ip-lane{font-size:13px}}
@container(max-width:650px){
.ip .ip-bar .ip-switch{width:100%}
.ip-switch select{display:block;flex:1}
.ip .ip-lane[data-visible=false]{display:none}
.ip .ip-lane{min-width:100%;font-size:14px}
}
`;
