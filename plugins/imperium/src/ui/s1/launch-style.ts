export const LAUNCH_STYLE = `
[data-part=s1-header]{
  --blue:var(--timeline-accent,var(--primary));--wash:color-mix(in oklab,var(--blue) 10%,transparent);
  display:grid;grid-template-columns:minmax(0,1fr);gap:12px;padding:18px 22px;margin-bottom:20px;
  font:14px/1.45 system-ui;border:1px solid var(--border);border-radius:16px;overflow-wrap:anywhere;
  background:linear-gradient(135deg,var(--wash),transparent 46%),color-mix(in oklab,var(--background) 94%,var(--muted))
}
[data-part=s1-header] [data-kind=chooseTask]{display:none}
[data-part=s1-header] [data-part=team]{display:grid;gap:18px}
[data-part=s1-header] [data-part=role]{display:flex;gap:10px}
[data-part=s1-header] [data-part=role]>span:first-child{margin-right:auto;flex:1}
[data-part=s1-header] [data-part=role]>b{text-align:center;min-width:16px}
[data-part=s1-header] small,[data-part=launch-form] [data-part=muted]{display:block;color:var(--muted-foreground);font-size:13px;margin-top:3px}
[data-part=s1-header] [data-part=role] button,[data-part=launch-form] button{font:inherit;color:inherit;background:transparent;border:1px solid var(--border);border-radius:8px;cursor:pointer;min-width:32px;min-height:32px}
[data-part=s1-header] [data-part=role] button:not([data-part]){font-size:17px}
[data-part=launch-form]{display:grid;gap:14px}
[data-part=launch-form] fieldset{margin:0;padding:16px 0 0;border:none;border-top:1px solid var(--border);min-width:0}
[data-part=launch-form] legend{float:left;width:100%;margin-bottom:10px;font-size:16px;font-weight:650}
[data-part=launch-form] fieldset>legend+*{clear:both}
[data-part=launch-form] label{display:flex;align-items:center;gap:10px;cursor:pointer;min-height:35px}
[data-part=launch-form] fieldset:first-child{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
[data-part=launch-form] fieldset:first-child legend{grid-column:1/-1;margin-bottom:0}
[data-part=launch-form] label:has(input[type=radio]){position:relative;display:block;padding:8px 4px;border:1px solid var(--border);border-radius:8px;text-align:center}
[data-part=launch-form] label:has(input[type=radio]):first-letter{text-transform:uppercase}
[data-part=launch-form] input[type=radio]{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer}
[data-part=launch-form] label:has(:focus-visible){outline:2px solid var(--blue);outline-offset:2px}
[data-part=launch-form] label:has(input[type=radio]:checked){color:var(--blue);background:var(--wash);border-color:var(--blue);font-weight:600}
[data-part=launch-form] >label input[type=checkbox], [data-part=launch-form] fieldset>label input[type=checkbox]{order:1;margin-left:auto;flex:none;width:17px;height:17px;accent-color:var(--blue)}
[data-part=launch-form] [data-part=attest]{border-top:1px solid var(--border);padding-top:16px;font-weight:650}
[data-part=launch-form] [data-part=actions]{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}
[data-part=launch-form] button{padding:7px 12px}
[data-part=launch-form] button[type=submit]{background:var(--primary);color:var(--primary-foreground);font-weight:600}
[data-part=launch-form] [data-part=no-project]{display:grid;gap:8px;justify-items:end}
[data-part=launch-form] [data-part=no-project] p{justify-self:start}
[data-part=launch-form] [role=note]{color:var(--warning-text,var(--foreground))}
[data-part=current-launch] summary{cursor:pointer;color:var(--muted-foreground);font-size:13px}
[data-part=current-launch]>span{display:block}
@container(max-width:500px){
 [data-part=s1-header]{padding:16px}
 [data-part=launch-form] fieldset:first-child{grid-template-columns:1fr;gap:6px}
}
`;
