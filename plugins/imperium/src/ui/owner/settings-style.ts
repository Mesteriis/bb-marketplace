export const SETTINGS_STYLE = `
[data-pane=board]:has([data-part=settings]:not([hidden])) > [data-part=heading]{width:100%;max-width:760px;box-sizing:border-box;margin-inline:auto;padding-inline:16px}
[data-part=settings]{container-type:inline-size;box-sizing:border-box;width:100%;max-width:760px;margin:auto;padding:8px 16px 30px;font:14px/1.45 system-ui;color:var(--foreground)}
[data-part=settings]>details{border-bottom:1px solid var(--border)}
[data-part=settings]>details>summary{cursor:pointer;padding:16px 8px;font-weight:600}
[data-part=confirmation]{
  --blue:var(--timeline-accent,var(--primary)); --wash:color-mix(in oklab,var(--blue) 10%,transparent);
  background:linear-gradient(135deg,var(--wash),transparent 46%),color-mix(in oklab,var(--background) 92%,var(--muted));
  border:1px solid var(--border);border-radius:16px;padding:clamp(12px,3vw,24px);backdrop-filter:blur(16px);margin-bottom:20px;overflow-wrap:anywhere;
}
[data-part=confirmation] :is(button,input){font:inherit;color:inherit;cursor:pointer}
[data-part=confirmation] button{background:var(--accent);border:1px solid var(--border);border-radius:8px;padding:7px 13px}
[data-part=confirmation] button:hover{background:var(--muted)}
[data-part=confirmation] button[type=submit]{background:var(--primary);color:var(--primary-foreground);font-weight:600}
[data-part=confirmation] :disabled{opacity:.55;cursor:default}
[data-part=confirmation] h3{font-size:16px;margin:0}
[data-part=confirmation] p{margin:6px 0;color:var(--muted-foreground)}
[data-part=confirmation] small{display:block;color:var(--muted-foreground);font-size:13px;margin-top:4px}
[data-part=confirm-title],[data-part=confirm-buttons]{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
[data-part=confirm-title] span{font-size:13px;margin-left:auto}
[data-part=confirm-title] span:before{content:"";display:inline-block;background:var(--success,var(--blue));width:7px;height:7px;border-radius:50%;margin-right:7px}
[data-part=confirmation] svg{flex:none}
[data-part=confirm-title] svg,[data-part=confirmation] label:has(:checked) svg{color:var(--blue)}
[data-part=confirmation] fieldset{margin:20px 0 14px;padding:0;min-width:0;border:0}
[data-part=confirmation] fieldset label{display:flex;align-items:center;gap:14px;padding:14px;border:1px solid transparent;border-radius:10px;cursor:pointer;transition:background .16s}
[data-part=confirmation] fieldset span{flex:1}
[data-part=confirmation] fieldset label:hover{background:var(--accent)}
[data-part=confirmation] fieldset label:has(:checked){background:var(--wash);border-color:color-mix(in oklab,var(--blue) 44%,transparent)}
[data-part=confirmation] input[type=radio]{appearance:auto;accent-color:var(--blue);margin:0;width:17px;height:17px;flex:none}
[data-part=confirmation] [data-part=change]{padding:14px;border-radius:10px;background:var(--accent);margin-bottom:16px}
[data-part=confirmation] [data-part=change]>button{margin:10px 0 4px}
[data-part=confirmation] [role=alert]{color:var(--destructive-text,var(--foreground))}
[data-part=confirmation] [data-part=secret-field]{position:relative}
[data-part=confirmation] [data-part=secret-field] input{display:block;cursor:text;width:100%;margin:7px 0;padding:6px 44px 6px 10px;background:var(--background);border:1px solid var(--border);border-radius:8px;height:42px}
[data-part=confirmation] [data-part=secret-field] button{position:absolute;bottom:4px;right:4px;display:grid;place-items:center;padding:6px;background:transparent;border:none}
[data-part=confirm-buttons]:not(:empty){justify-content:flex-end;margin-top:16px}
[data-part=confirmation] :focus-visible{outline:2px solid var(--blue);outline-offset:2px}
@container (max-width:550px){[data-part=confirmation] fieldset label{gap:8px;padding:9px}[data-part=confirmation] fieldset svg{display:none}}
@media(prefers-reduced-motion:no-preference){[data-part=confirmation] [data-part=change]{animation:imperium-rise .18s ease-out}}
`;
