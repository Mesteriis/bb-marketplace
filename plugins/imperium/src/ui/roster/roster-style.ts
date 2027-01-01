export const STYLE = `
[data-part=roster] {
  container: roster / inline-size; position:relative; max-width:1240px; margin:auto; padding:16px;
  font:14px/1.45 system-ui; color:var(--foreground); overflow-wrap:anywhere;
  --blue:var(--timeline-accent,var(--primary)); --wash:color-mix(in oklab,var(--blue) 10%,transparent);
}
[data-part=roster] * {box-sizing:border-box;min-width:0}
[data-part=roster] :is(button,select,input[type=text],textarea) {font:inherit;color:inherit;background:transparent;border:1px solid var(--border);border-radius:8px;min-height:37px;padding:6px 12px}
[data-part=roster] :is(button,summary,select){cursor:pointer}
[data-part=roster] button:hover{background:var(--accent)}
[data-part=roster] button[aria-disabled=true]{opacity:.55;cursor:default}
[data-part=roster] :focus-visible{outline:2px solid var(--blue);outline-offset:2px}
[data-part=roster] [role=tablist]{display:flex;width:fit-content;padding:3px;border-radius:10px;background:var(--muted)}
[data-part=roster] button[role=tab]{border:0;min-height:32px}
[data-part=roster] button[role=tab][aria-selected=true]{background:var(--background);font-weight:650}
[data-part=roster] [data-part=columns]{display:grid;grid-template-columns:32% 1fr;align-items:start;gap:22px;margin-top:22px}
[data-part=roster] [data-part=new]{position:absolute;top:17px;right:16px}
[data-part=roster] [data-part=new]:before{content:"＋";margin-right:8px}
[data-part=roster] :is([data-part=new],form>button[type=submit],[data-part=buttons]>button:last-child,[data-part=publish]>div:first-child button,[data-part=actions] button:last-child){
  background:var(--primary);color:var(--primary-foreground);font-weight:600
}
[data-part=roster] [data-part=main]{border:1px solid var(--border);border-radius:16px;padding:clamp(16px,3cqi,24px);background:linear-gradient(135deg,var(--wash),transparent 40%),color-mix(in oklab,var(--background) 94%,var(--muted))}
[data-part=roster] [data-part=list]{list-style:none;padding:0;margin:0}
[data-part=roster] [data-part=list] button{display:grid;grid-template-columns:auto 1fr auto;align-items:center;text-align:left;width:100%;border-color:transparent;border-radius:12px;padding:13px 12px;gap:3px 12px;margin-bottom:4px}
[data-part=roster] [data-part=list] button:is([aria-current=true],[aria-expanded=true]){background:var(--wash);border-color:color-mix(in oklab,var(--blue) 45%,transparent)}
[data-part=roster] [data-part=list] [data-part=muted]{grid-column:2}
[data-part=emblem]{grid-row:1/3;display:grid;place-items:center;width:40px;height:40px;background:color-mix(in oklab,currentColor 12%,transparent);color:var(--attention);border-radius:12px}
[data-dept=mechanicus]{color:var(--blue)}
[data-dept=inquisition]{color:var(--success)}
[data-dept=administratum]{color:color-mix(in oklch,var(--blue),var(--destructive-text))}
[data-part=roster] [aria-current]:after,[data-part=roster] [data-part=version]:before{content:"";grid-area:1/3/3/4;display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--success);margin-right:5px}
[data-part=roster] [data-draft=true]:after{background:var(--attention)}
[data-part=roster] [data-part=profile]{display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:20px;margin-bottom:20px}
[data-part=roster] [data-part=version]{margin-left:auto}
[data-part=roster] :is(small,[data-part=muted]){color:var(--muted-foreground);font-size:13px}
[data-part=roster] h4{font-size:18px;margin:0}
[data-part=roster] h5,[data-part=roster] legend{font-weight:650;font-size:16px;margin:0 0 10px}
[data-part=roster] form{display:grid;gap:17px}
[data-part=roster] [data-part=sources]{display:grid;grid-template-columns:1fr 1fr;gap:16px}
[data-part=roster] [data-part=field]{display:grid;gap:6px}
[data-part=roster] [data-part=role-texts]{display:grid;gap:12px;margin-block:12px}
[data-part=roster] textarea{width:100%;resize:vertical}
[data-part=roster] [data-part=role-diff]{margin-top:16px}
[data-part=roster] [data-part=role-diff] li{white-space:pre-wrap}
[data-part=roster] [data-part=role-conflict]{border:1px solid var(--border);padding:12px;margin-block:12px;border-radius:8px}
[data-part=roster] [data-part=role-conflict] dd{white-space:pre-wrap}
[data-part=roster] [data-part=role-resource-catalog]{margin-block:12px}
[data-part=roster] [data-part=role-resource-summary]{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;list-style-position:inside}
[data-part=roster] [data-part=role-toolset-status]{color:var(--muted-foreground);margin-block:4px 12px}
[data-part=roster] [data-part=role-toolset-status] p{margin-block:4px}
[data-part=roster] [data-part=role-builtin-options]{display:grid;grid-template-columns:repeat(auto-fit,minmax(106px,1fr));column-gap:16px}
[data-part=roster] select{width:100%;background:var(--background)}
[data-part=roster] fieldset{margin:0;padding:0;border:0}
[data-part=roster] [data-part=check]{display:flex;flex-direction:row-reverse;align-items:center;justify-content:space-between;gap:12px;min-height:38px;cursor:pointer}
[data-part=roster] input[type=checkbox]{flex:none;width:17px;height:17px;accent-color:var(--blue)}
[data-part=roster] summary{font-weight:600;padding:14px 0}
[data-part=roster] [data-part=role-resources]{border-block:1px solid var(--border);padding-bottom:8px}
[data-part=roster] [data-part=resource-lists]{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:16px;margin-top:16px}
[data-part=roster] [data-part=role-catalog-actions]{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
[data-part=roster] [data-part=role-skills-link]{align-self:center;color:var(--blue);padding:6px}
[data-part=roster] [data-part=resource-chosen]{display:grid;gap:8px;padding:0;list-style:none}
[data-part=roster] [data-part=resource-chosen] li{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
[data-part=roster] [data-part=resource-options]{max-height:230px;overflow:auto;padding-right:6px}
[data-part=roster] [data-part=resource-options]>div{border-bottom:1px solid var(--border);padding-bottom:6px}
[data-part=roster] [data-part=resource-options] small{display:block}
@container roster (max-width:720px){[data-part=roster] [data-part=resource-lists]{grid-template-columns:1fr}}
[data-part=roster] [data-part=archive]{border-top:1px solid var(--border);margin-top:16px}
[data-part=roster] [data-part=archive-action]{border-top:1px solid var(--border);margin-top:16px;padding-top:16px}
[data-part=roster] [data-part=note]{background:var(--wash);border-radius:10px;padding:13px;font-size:13px}
[data-part=roster] [data-part=buttons]{display:flex;align-items:start;justify-content:flex-end;gap:10px;flex-wrap:wrap;margin-top:16px}
[data-part=roster] form>button{justify-self:end}
[data-part=roster] [data-part=widened] code{font-size:12px;color:var(--muted-foreground)}
[data-part=roster] [data-part=widened]{padding-left:22px;margin-block:16px;line-height:2}
[data-part=roster] [data-part=compact]{display:none}
[data-part=roster] [data-part=list] button b{grid-column:2}
@container roster (max-width:720px){
  [data-part=roster] [data-part=columns],[data-part=roster] [data-part=sources]{grid-template-columns:1fr;gap:12px;margin-top:12px}
  [data-part=roster] [data-part=compact]{display:block}
  [data-part=roster] [data-part=side]:has([aria-current]) :is(ul,details),[data-part=roster] [data-part=list] button{display:none}
  [data-part=roster] [data-part=version]{margin-left:0}
}
@container roster (max-width:320px){
  [data-part=roster] [data-part=new]{position:static;justify-self:end}
}
@media(prefers-reduced-motion:no-preference){[data-part=roster] button{transition:background .16s,border-color .16s}}
`;
