export const schemeStyles = `
.scheme-view {
  --scheme-bg: var(--background, #fff);
  --scheme-card: var(--muted, #f6f6f8);
  --scheme-border: var(--border, #d9d9e0);
  --scheme-text: var(--foreground, #1c1b22);
  --scheme-caption: var(--muted-foreground, #6b6a76);
  --scheme-edge: #9a99a6;
  --scheme-focus: #6d4fd8;
  --scheme-two: #c2620a;
  color:var(--scheme-text); min-width:0; display:grid; gap:12px;
}
:is(.dark, [data-theme="dark"]) .scheme-view {
  --scheme-bg: var(--background, #1c1b22);
  --scheme-card: var(--muted, #292831);
  --scheme-border: var(--border, #3d3b48);
  --scheme-text: var(--foreground, #f1f0f5);
  --scheme-caption: var(--muted-foreground, #a3a1b0);
  --scheme-edge: #737183;
  --scheme-focus: #b79bff;
  --scheme-two: #f0a254;
}
.scheme-view header, .scheme-legend { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; }
.scheme-view header h3, .project-map .scheme-view header h3 { margin:0; font-size:17px; }
.scheme-view p { margin:0; }
.scheme-legend { color:var(--scheme-caption); font-size:13px; }
.scheme-legend span { display:inline-flex; gap:7px; align-items:center; }
.scheme-legend i { width:22px; border-top:2px solid var(--scheme-edge); }
.scheme-legend i[data-two] { border-color:var(--scheme-two); }
.scheme-view-actions, .scheme-view-actions [role=group] { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.scheme-view-actions { gap:8px 16px; }
.scheme-view-actions button[aria-pressed=true] { border-color:var(--scheme-focus); font-weight:600; }
.scheme-tests { display:inline-flex; gap:6px; align-items:center; }
.scheme-canvas { overflow:auto; min-width:0; }
.scheme-canvas svg { display:block; width:min(100%, var(--scheme-width)); min-width:min(680px, var(--scheme-width)); height:auto; }
.scheme-node {
  appearance:none; box-sizing:border-box; width:100%; height:100%; border:1px solid var(--scheme-border); border-radius:8px;
  background:var(--scheme-card); color:var(--scheme-text); text-align:left; padding:6px 13px;
  display:flex; flex-direction:column; justify-content:center; gap:3px; cursor:pointer; font:inherit;
}
.scheme-node strong { font-size:13px; line-height:16px; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.scheme-node small { color:var(--scheme-caption); font-size:12px; line-height:14px; }
.scheme-node[data-selected="true"] { box-shadow:inset 0 0 0 2px var(--scheme-focus); }
.scheme-node:focus-visible { outline:1px dashed var(--scheme-focus); outline-offset:-4px; }
.scheme-node[data-muted="true"], .scheme-edge[data-muted="true"] { opacity:.18; }
.scheme-edge { fill:none; stroke:var(--scheme-edge); }
.scheme-edge[data-kind="two"] { stroke:var(--scheme-two); }
.scheme-edge[data-kind="on"] { stroke:var(--scheme-focus); }
.scheme-count { pointer-events:none; }
.scheme-count rect { fill:var(--scheme-bg); }
.scheme-count text { fill:var(--scheme-caption); text-anchor:middle; font-size:11px; }
.scheme-nodes { display:flex; flex-wrap:wrap; gap:8px; }
.scheme-nodes button { text-align:left; white-space:normal; }
.scheme-links { display:grid; gap:5px; }
.scheme-links summary { cursor:pointer; color:var(--scheme-caption); }
.scheme-links summary:focus-visible { outline:2px solid var(--scheme-focus); }
.scheme-links code { overflow-wrap:anywhere; }
`;
