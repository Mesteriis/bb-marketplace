// Общие части артборд-генератора Commander 2b: токены v2, CSS, иконки, компоненты.
// Иконки — lucide (ISC), файлы из ../icons; подставляются как CSS-маски data-URI.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const iconDir = join(here, "..", "icons");

export const state = { used: new Set(), ord: 0, badges: false };
export const resetPage = (badges = false) => { state.used = new Set(); state.ord = 0; state.badges = badges; };

export const I = (name, cls = "") => {
  state.used.add(name);
  return `<span class="i ${cls} ic-${name}" aria-hidden="true"></span>`;
};
const iconCss = () => [...state.used].map((n) => {
  const svg = readFileSync(join(iconDir, `${n}.svg`), "utf8");
  return `.ic-${n}{--m:url("data:image/svg+xml,${encodeURIComponent(svg)}")}`;
}).join("\n");

export const BASE_CSS = `
:root{
  --canvas:oklch(19.5% 0 0); --ink:oklch(81% 0 0);
  --bg:var(--canvas); --fg:var(--ink);
  --muted-fg:color-mix(in oklch,var(--ink) 62%,var(--canvas));
  --accent:color-mix(in oklch,var(--ink) 13%,var(--canvas));
  --muted:color-mix(in oklch,var(--ink) 16%,var(--canvas));
  --border:color-mix(in oklch,var(--ink) 19.4%,var(--canvas));
  --seam:color-mix(in oklch,var(--ink) 11%,var(--canvas));
  --sidebar:color-mix(in oklch,var(--ink) 4.3%,var(--canvas));
  --field:color-mix(in oklch,var(--ink) 3.5%,var(--canvas));
  --primary:oklch(82% 0 0); --primary-fg:oklch(21.78% 0 0);
  --success:oklch(74% .15 155); --warning:oklch(75% .16 50); --destructive:oklch(65% .16 22); --info:oklch(72% .11 245);
  --sel:var(--warning);
  --cursor:color-mix(in oklch,var(--info) 22%,var(--canvas));
  --radius:8px; --row-h:28px; --font-size:13px;
}
*{box-sizing:border-box;margin:0}
html,body{width:var(--W,1440px);height:1024px;overflow:hidden}
body{background:var(--bg);color:var(--fg);font:var(--font-size)/1.4 Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;font-feature-settings:"tnum"}
.i{display:inline-block;width:16px;height:16px;flex:none;background:currentColor;-webkit-mask:var(--m) center/contain no-repeat;mask:var(--m) center/contain no-repeat}
.i.sm{width:14px;height:14px}
button{font:inherit;color:inherit;background:none;border:0;cursor:default}
input{font:inherit;color:inherit}
button:focus-visible,[tabindex]:focus-visible,input:focus-visible{outline:2px solid var(--info);outline-offset:-2px;border-radius:4px}
.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12px}
.chrome{display:flex;height:1024px}
.rail{width:48px;background:var(--sidebar);border-right:1px solid var(--seam);display:flex;flex-direction:column;align-items:center;gap:14px;padding-top:14px;color:var(--muted-fg);flex:none}
.rail .on{color:var(--fg);background:var(--accent);border-radius:6px;padding:5px}
.page{flex:1;display:flex;flex-direction:column;min-width:0;position:relative}
.pagehead{height:44px;display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--seam);flex:none}
.pagehead h1{font-size:14px;font-weight:600}
.pagehead .sep{color:var(--muted-fg)}
.pagehead h1.cur{font-weight:600}
.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:999px;background:var(--accent);color:var(--fg);font-size:12px;white-space:nowrap}
.chip.ghost{background:transparent;border:1px solid var(--border);color:var(--muted-fg)}
.kbd{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:18px;padding:0 4px;border-radius:4px;border:1px solid var(--border);font-size:11px;color:var(--muted-fg);font-variant-numeric:tabular-nums;white-space:nowrap}
table{border-collapse:collapse;width:100%;table-layout:fixed}
th{font-weight:500;color:var(--muted-fg);text-align:left;height:28px;padding:0 10px;border-bottom:1px solid var(--seam);font-size:12px;white-space:nowrap}
td{height:36px;padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
tr.cur td{background:var(--cursor)}
tr.cur td:first-child{box-shadow:inset 2px 0 0 var(--info)}
.namecell{display:flex;align-items:center;gap:8px;min-width:0}
.namecell .name{overflow:hidden;text-overflow:ellipsis;font-weight:500}
.sub2{font-size:12px;color:var(--muted-fg)}
.tone-warn{color:var(--warning)} .tone-good{color:var(--success)} .tone-info{color:var(--info)} .tone-bad{color:var(--destructive)} .muted{color:var(--muted-fg)}
.btn{height:28px;padding:0 10px;border-radius:6px;border:1px solid var(--border);font-size:12px;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;transition:background-color .12s,border-color .12s}
.btn:hover{background:var(--accent)} .btn:active{background:var(--muted)}
.btn.primary{background:var(--primary);color:var(--primary-fg);border-color:transparent}
.btn.primary:hover{background:color-mix(in oklch,var(--primary) 88%,white)}
.btn.danger{background:color-mix(in oklch,var(--destructive) 18%,var(--canvas));color:var(--destructive);border-color:color-mix(in oklch,var(--destructive) 45%,var(--canvas))}
.btn.danger:hover{background:color-mix(in oklch,var(--destructive) 26%,var(--canvas))}
.btn[disabled],.btn.off{opacity:.42}
.btn .kbd{margin-left:2px;border:0;padding:0;min-width:auto;color:inherit;opacity:.7}
.btn.lg{height:32px}
.tag{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border-radius:4px;font-size:11px;background:var(--accent);color:var(--muted-fg);white-space:nowrap}
.tag.warn{background:color-mix(in oklch,var(--warning) 16%,var(--canvas));color:var(--warning)}
.tag.good{background:color-mix(in oklch,var(--success) 16%,var(--canvas));color:var(--success)}
.tag.info{background:color-mix(in oklch,var(--info) 16%,var(--canvas));color:var(--info)}
.tag.bad{background:color-mix(in oklch,var(--destructive) 16%,var(--canvas));color:var(--destructive)}
.tag.proto{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:11px;letter-spacing:.02em;min-width:40px;justify-content:center;color:var(--fg);background:var(--muted)}
.bar{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--seam);flex-wrap:wrap;flex:none}
.field{height:30px;display:flex;align-items:center;gap:6px;padding:0 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;min-width:120px}
.field .ph{color:var(--muted-fg)} .field.wide{flex:1}
.seg{display:inline-flex;border:1px solid var(--border);border-radius:6px;overflow:hidden}
.seg>span,.seg>button{padding:4px 10px;font-size:12px;color:var(--muted-fg);display:inline-flex;align-items:center;gap:6px;height:26px}
.seg>.on{background:var(--accent);color:var(--fg)}
.seg>.on.warn{background:color-mix(in oklch,var(--warning) 18%,var(--canvas));color:var(--warning)}
.seg>.on.bad{background:color-mix(in oklch,var(--destructive) 18%,var(--canvas));color:var(--destructive)}
.seg>span+span{border-left:1px solid var(--border)}
.foot{height:32px;display:flex;align-items:center;gap:10px;padding:0 12px;border-top:1px solid var(--seam);font-size:12px;color:var(--muted-fg);flex:none}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block}

/* список подключений */
.conn{flex:1;display:grid;grid-template-columns:1fr 400px;min-height:0}
.fld>.seg{align-self:flex-start}
.listcol{display:flex;flex-direction:column;min-height:0;min-width:0;border-right:1px solid var(--seam)}
.list{flex:1;overflow:hidden;padding:0 4px}
.insp{display:flex;flex-direction:column;background:var(--sidebar);min-height:0;min-width:0;overflow:hidden}
.insp .ih{padding:16px 16px 12px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--seam)}
.insp .ih h2{font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}
.isec{padding:12px 16px;border-bottom:1px solid var(--seam);display:flex;flex-direction:column;gap:8px}
.isec h3{font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px;color:var(--fg)}
.kv{display:flex;justify-content:space-between;gap:12px;font-size:12px} .kv span{color:var(--muted-fg)} .kv b{font-weight:500;text-align:right;min-width:0;overflow:hidden;text-overflow:ellipsis}
.iacts{margin-top:auto;padding:12px 16px;display:flex;gap:6px;flex-wrap:wrap;border-top:1px solid var(--seam)}
.secbox{display:flex;gap:10px;align-items:flex-start;font-size:12px}
.secbox .t{display:flex;flex-direction:column;gap:2px;min-width:0}
.callout{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:8px;font-size:12px;line-height:1.45;background:color-mix(in oklch,var(--info) 10%,var(--canvas));border:1px solid color-mix(in oklch,var(--info) 28%,var(--canvas))}
.callout .i{margin-top:1px}
.callout .t{display:flex;flex-direction:column;gap:4px;min-width:0}
.callout .t b{font-weight:600}
.callout.warn{background:color-mix(in oklch,var(--warning) 11%,var(--canvas));border-color:color-mix(in oklch,var(--warning) 34%,var(--canvas));color:var(--fg)}
.callout.warn>.i{color:var(--warning)}
.callout.bad{background:color-mix(in oklch,var(--destructive) 11%,var(--canvas));border-color:color-mix(in oklch,var(--destructive) 42%,var(--canvas))}
.callout.bad>.i{color:var(--destructive)}
.callout.good{background:color-mix(in oklch,var(--success) 9%,var(--canvas));border-color:color-mix(in oklch,var(--success) 30%,var(--canvas))}
.callout.good>.i{color:var(--success)}
.callout.info>.i{color:var(--info)}
.callout .sub2{color:var(--muted-fg)}

/* оверлеи и формы */
.scrim{position:absolute;inset:0;background:color-mix(in oklch,black 58%,transparent);display:flex;align-items:center;justify-content:center;z-index:5}
.dlg{width:var(--dw,720px);max-width:calc(100% - 32px);max-height:calc(100% - 32px);background:var(--canvas);border:1px solid var(--border);border-radius:12px;box-shadow:0 24px 64px rgb(0 0 0/.45);display:flex;flex-direction:column;overflow:hidden}
.dlg>header{padding:16px 20px 4px;display:flex;gap:10px;align-items:flex-start;flex:none}
.dlg>header h2{font-size:15px;font-weight:600;text-wrap:balance}
.dlg>header .i{margin-top:2px}
.dlg .lead{color:var(--muted-fg);font-size:12px;padding:0 20px 12px 46px;flex:none;text-wrap:pretty}
.dlg .body{overflow:hidden;display:flex;flex-direction:column;min-height:0}
.dlg>footer{padding:12px 20px 16px;display:flex;align-items:center;gap:8px;border-top:1px solid var(--seam);flex:none}
.dlg>footer .grow{flex:1;min-width:0}
.fsec{padding:12px 20px;border-top:1px solid var(--seam);display:flex;flex-direction:column;gap:10px}
.fsec>h3{font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px}
.frow{display:grid;gap:12px}
.fld{display:flex;flex-direction:column;gap:5px;min-width:0;position:relative}
.fld>label,.fld>.lbl{font-size:12px;color:var(--muted-fg);display:flex;align-items:center;gap:6px}
.lbl{font-size:12px;color:var(--muted-fg)}
.inp{height:32px;width:100%;border:1px solid var(--border);border-radius:6px;padding:0 10px;font-size:13px;background:var(--field);display:flex;align-items:center;gap:8px;min-width:0}
input.inp{outline-offset:-1px}
.inp.foc{outline:2px solid var(--info);outline-offset:-1px;border-color:transparent}
.inp.ro{color:var(--muted-fg);background:transparent}
.inp.err{border-color:var(--destructive)}
.inp.mono,input.mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12px}
.hint{font-size:12px;color:var(--muted-fg);line-height:1.4;text-wrap:pretty}
.hint.bad{color:var(--destructive)} .hint.warn{color:var(--warning)}
.chk{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.4}
.bx{width:16px;height:16px;border-radius:4px;border:1px solid var(--border);display:inline-flex;align-items:center;justify-content:center;flex:none;margin-top:1px;background:var(--field)}
.bx.on{background:var(--primary);color:var(--primary-fg);border-color:transparent}
.lockrow{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border:1px dashed var(--border);border-radius:6px;font-size:13px;color:var(--muted-fg)}
.lockrow b{font-weight:500;color:var(--fg)}
.ord{position:absolute;right:-8px;top:-4px;min-width:18px;height:18px;border-radius:9px;background:var(--info);color:oklch(20% 0 0);font:600 11px/18px Inter,system-ui,sans-serif;text-align:center;font-style:normal;padding:0 4px;z-index:3}
.spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--muted);border-top-color:var(--info);display:inline-block;flex:none;animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none}.sk{animation:none}}
.sk{background:linear-gradient(90deg,var(--muted),color-mix(in oklch,var(--ink) 22%,var(--canvas)),var(--muted));background-size:200% 100%;border-radius:4px;height:12px;animation:shim 1.4s ease-in-out infinite;opacity:.55}
@keyframes shim{to{background-position:-200% 0}}
.fp{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12px;line-height:1.7;letter-spacing:.01em;display:flex;flex-direction:column}
.fp b{font-weight:600;color:var(--destructive);background:color-mix(in oklch,var(--destructive) 16%,transparent);border-radius:2px}
.certgrid{display:grid;grid-template-columns:120px 1fr;gap:6px 12px;font-size:12px}
.certgrid dt{color:var(--muted-fg)} .certgrid dd{margin:0;min-width:0;overflow-wrap:anywhere}
.card2{border:1px solid var(--border);border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:10px;min-width:0}
.card2 h3{font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px}
.w7 .hide7{display:none}
.w7 .dlg .fsec{padding:8px 20px;gap:7px}
.w7 .dlg .lead{padding-bottom:6px}
`;

export function rail() {
  return `<nav class="rail" data-dc-id="bb-rail" aria-label="Разделы BB">${I("history")}${I("list-checks")}${I("search")}<span class="on" title="Commander">${I("columns-2")}</span>${I("terminal")}</nav>`;
}

export function pagehead({ w7 = false } = {}) {
  return `<header class="pagehead" data-dc-id="pagehead"><h1>Commander</h1><span class="sep">/</span><h1 class="cur">Подключения</h1>${w7 ? "" : `<span class="chip ghost">${I("keyboard", "sm")}Ctrl+F — подключения · ? — клавиши</span>`}<span style="flex:1"></span><button class="btn primary" data-dc-id="btn-new">Новое подключение<span class="kbd">⌘N</span></button></header>`;
}

export function shell({ title, body, overlay = "", w = 1440, head, extraCss = "", w7 = false }) {
  const railHtml = rail();
  const headHtml = head ?? pagehead({ w7 });
  const css = BASE_CSS + extraCss + "\n" + iconCss();
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${title}</title><style>:root{--W:${w}px}\n${css}</style><link rel="stylesheet" href="tweaks.css"></head><body class="${w7 ? "w7" : ""}"><div class="chrome">${railHtml}<main class="page">${headHtml}${body}${overlay}</main></div></body></html>`;
}

// --- компоненты ---
export const tag = (tone, text, icon) => `<span class="tag ${tone}">${icon ? I(icon, "sm") : ""}${text}</span>`;
export const dlg = ({ id, w = 720, icon, title, lead, body, footer, tone }) =>
  `<div class="scrim" data-dc-id="scrim"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="${id}-t" data-dc-id="${id}" style="--dw:${w}px"><header>${icon ? I(icon, tone ? `tone-${tone}` : "") : ""}<h2 id="${id}-t">${title}</h2></header>${lead ? `<div class="lead">${lead}</div>` : ""}<div class="body">${body}</div><footer>${footer}</footer></div></div>`;

export const ord = () => (state.badges ? `<i class="ord">${++state.ord}</i>` : "");
export const fld = (label, control, hint = "", { id = "", cols = "" } = {}) =>
  `<div class="fld" ${id ? `data-dc-id="${id}"` : ""} style="${cols}"><label>${label}</label>${control}${hint ? `<div class="hint">${hint}</div>` : ""}${ord()}</div>`;
export const inp = (value, { ph = "", foc = false, mono = false, err = false, ro = false, label = "", type = "text" } = {}) =>
  `<input class="inp ${foc ? "foc" : ""} ${mono ? "mono" : ""} ${err ? "err" : ""} ${ro ? "ro" : ""}" type="${type}" value="${value}" placeholder="${ph}" aria-label="${label}" ${ro ? "readonly" : ""}>`;
export const seg = (items, onIdx, tone = "") =>
  `<span class="seg" role="radiogroup">${items.map((t, i) => `<span role="radio" aria-checked="${i === onIdx}" class="${i === onIdx ? "on " + tone : ""}">${t}</span>`).join("")}</span>`;
export const chk = (on, text) => `<div class="chk"><span class="bx ${on ? "on" : ""}" role="checkbox" aria-checked="${on}">${on ? I("check", "sm") : ""}</span><span>${text}</span></div>`;
export const callout = (tone, icon, title, text, extra = "") =>
  `<div class="callout ${tone}">${I(icon)}<div class="t"><b>${title}</b><span>${text}</span>${extra}</div></div>`;
export const kv = (rows) => rows.map(([k, v]) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`).join("");

// отпечаток: 32 байта (пример, не настоящий)
export const FP_A = "3F A9 C1 07 5E B2 88 D4 19 6C F0 2A 73 E5 0B 9D 44 A1 8E 36 C7 5F 12 B9 D0 68 3A F4 91 2C 7E 05".split(" ");
export const FP_B = "3F A9 C1 07 5E B2 88 D4 19 6C F0 2A 73 E5 0B 9D 8B 17 D2 4E C7 5F 12 B9 D0 68 3A F4 6A 90 7E 05".split(" ");
export function fpRows(bytes, other = null) {
  const rows = [];
  for (let r = 0; r < 4; r++) {
    const cells = bytes.slice(r * 8, r * 8 + 8).map((b, i) => (other && other[r * 8 + i] !== b ? `<b>${b}</b>` : b));
    rows.push(`<span>${cells.join(":")}</span>`);
  }
  return `<div class="fp" aria-label="Отпечаток SHA-256">${rows.join("")}</div>`;
}

// --- данные макета (демонстрационные; адреса не настоящие) ---
export const PROFILES = [
  { id: "assets-prod", proto: "S3", host: "s3.example.test", port: 443, target: "бакет site-assets", kv: [["Сервер", "s3.example.test:443"], ["Бакет", "site-assets"], ["Регион", "eu-central-1"]], prot: ["good", "TLS · системный сертификат", "lock"], protKv: [["TLS", "обязателен"], ["Сертификат", "системный, доверенный"]], secret: "set", secDate: "27.11.2026 18:05", agents: 2, user: "commander-sync", probe: ["ok", "28.11.2026 14:20"], write: "атомарно, подтверждено 28.11.2026" },
  { id: "minio-stand", proto: "S3", host: "127.0.0.1", port: 9000, target: "бакет commander-test", kv: [["Сервер", "127.0.0.1:9000"], ["Бакет", "commander-test"], ["Регион", "us-east-1"]], prot: ["info", "TLS · отпечаток закреплён", "hash"], protKv: [["TLS", "обязателен"], ["Сертификат", "самоподписанный, отпечаток листа закреплён 28.11.2026"]], secret: "set", secDate: "28.11.2026 11:40", agents: 0, user: "stand-user", probe: ["ok", "28.11.2026 11:42"], write: "атомарно, подтверждено 28.11.2026" },
  { id: "docs-webdav", proto: "DAV", host: "dav.example.test", port: 443, target: "/files/alex/docs", kv: [["Сервер", "dav.example.test:443"], ["Корень", "/files/alex/docs"]], prot: ["good", "TLS · системный сертификат", "lock"], protKv: [["TLS", "обязателен"], ["Сертификат", "системный, доверенный"]], secret: "set", secDate: "20.11.2026 09:12", agents: 1, user: "alex", probe: ["warn", "28.11.2026 09:05"], write: "не подтверждено (проба 28.11.2026) — запись отказана" },
  { id: "nas-share", proto: "SMB", host: "nas.example.test", port: 445, target: "share backup", kv: [["Сервер", "nas.example.test:445"], ["Share", "backup"]], prot: ["warn", "Шифрование желательное", "triangle-alert"], protKv: [["Подпись", "обязательна"], ["Шифрование", "желательное — данные могут идти открыто"], ["Согласие владельца", "дано 21.11.2026"]], secret: "set", secDate: "21.11.2026 19:30", agents: 0, user: "backup-rw", domain: "WORKGROUP", probe: ["ok", "27.11.2026 20:11"], write: "атомарно, подтверждено 27.11.2026" },
  { id: "old-ftp", proto: "FTP", host: "ftp.example.test", port: 21, target: "/", kv: [["Сервер", "ftp.example.test:21"], ["Корень", "/"]], prot: ["bad", "Без шифрования", "shield-alert"], protKv: [["TLS", "нет — пароль и данные открытым текстом"], ["Согласие владельца", "дано 12.11.2026"]], secret: "set", secDate: "12.11.2026 10:02", agents: 0, user: "legacy", probe: ["ok", "26.11.2026 12:30"], write: "не подтверждено; окно проверки разрешено владельцем 12.11.2026" },
  { id: "media-ftps", proto: "FTP", host: "ftp.example.test", port: 990, target: "/media", kv: [["Сервер", "ftp.example.test:990"], ["Корень", "/media"]], prot: ["info", "Неявный TLS · отпечаток", "hash"], protKv: [["TLS", "неявный (FTPS)"], ["Сертификат", "отпечаток листа закреплён 25.11.2026"]], secret: "reset", secDate: "", agents: 0, user: "media", probe: null, write: "не проверено — запись отказана" },
];

export const CAPS = [
  ["list", "Список"], ["stat", "Метаданные"], ["read", "Чтение"], ["write", "Запись"], ["mkdir", "Создать каталог"], ["rename", "Переименование"], ["remove", "Удаление"],
  ["atomicReplace", "Атомарная замена"], ["serverSideCopy", "Копия на сервере"], ["seek", "Чтение с позиции"], ["checksum", "Контрольная сумма на сервере"], ["watch", "Слежение"], ["trash", "Корзина"], ["permissions", "Права доступа"],
];
// y — есть, n — нет, w — условно (номер сноски). Значения-гипотеза до ADR 0003.
export const MATRIX = {
  S3: { list: "y", stat: "y", read: "y", write: ["y", 1], mkdir: ["y", 2], rename: "n", remove: "y", atomicReplace: ["y", 3], serverSideCopy: "y", seek: "y", checksum: "n", watch: "n", trash: "n", permissions: "n" },
  DAV: { list: "y", stat: "y", read: "y", write: "y", mkdir: "y", rename: ["y", 4], remove: "y", atomicReplace: ["w", 5], serverSideCopy: "y", seek: ["w", 6], checksum: "n", watch: "n", trash: "n", permissions: "n" },
  SMB: { list: "y", stat: "y", read: "y", write: "y", mkdir: "y", rename: "y", remove: "y", atomicReplace: ["w", 7], serverSideCopy: ["w", 8], seek: "y", checksum: "n", watch: "n", trash: "n", permissions: ["w", 9] },
  FTP: { list: "y", stat: ["w", 10], read: "y", write: "y", mkdir: "y", rename: "y", remove: "y", atomicReplace: "n", serverSideCopy: "n", seek: ["w", 11], checksum: ["w", 12], watch: "n", trash: "n", permissions: ["w", 13] },
};
export const SIDE_ROWS = [
  ["Версия цели (ETag)", { S3: ["y", "ETag"], DAV: ["w", "если сервер отдаёт", 5], SMB: ["n", "нет"], FTP: ["n", "нет"] }],
  ["Точность времени", { S3: ["y", "1 с"], DAV: ["y", "1 с"], SMB: ["y", "100 нс"], FTP: ["w", "1 мин или 1 с", 10] }],
  ["Время после копии", { S3: ["y", "сохраняется"], DAV: ["w", "PROPPATCH", 14], SMB: ["y", "сохраняется"], FTP: ["w", "MFMT", 15] }],
];
export const NOTES = {
  1: "S3: большой файл пишется напрямую по частям (multipart), без temp и rename; итог сверяется по SHA-256.",
  2: "S3: каталог — это префикс; пустой каталог хранится как отдельный ключ.",
  3: "S3: условная запись If-Match / If-None-Match, окна проверки нет.",
  4: "WebDAV: MOVE с Overwrite: F — отказ, если цель уже есть.",
  5: "WebDAV: без ETag замена не объявляется; с ETag — по If.",
  6: "WebDAV: Range зависит от сервера; проверяется при «Проверить подключение».",
  7: "SMB: замена с окном проверки по размеру и времени.",
  8: "SMB: серверная копия — если сервер поддерживает copychunk.",
  9: "SMB: права Windows не отображаются в режим полностью.",
  10: "FTP: MLST/MDTM есть не везде; без них время в минутах («min»), пары в синхронизации — «неизвестно».",
  11: "FTP: возобновление REST; зависит от сервера.",
  12: "FTP: сумма — только если сервер знает XSHA256.",
  13: "FTP: SITE CHMOD, не везде.",
  14: "WebDAV: время сохраняется через PROPPATCH, если сервер принимает; иначе «неизвестно».",
  15: "FTP: время сохраняется через MFMT, если есть; иначе «неизвестно».",
};
export const capCell = (v) => {
  const [k, n] = Array.isArray(v) ? v : [v, null];
  const sup = n ? `<sup class="fn">${n}</sup>` : "";
  if (k === "y") return `<span class="cap y">${I("check", "sm")}есть${sup}</span>`;
  if (k === "w") return `<span class="cap w">${I("triangle-alert", "sm")}условно${sup}</span>`;
  return `<span class="cap n">—<span class="sr">нет</span></span>`;
};
export const MATRIX_CSS = `
.cap{display:inline-flex;align-items:center;gap:5px;font-size:12px}
.cap.y{color:var(--success)} .cap.w{color:var(--warning)} .cap.n{color:var(--muted-fg)}
.cap .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
sup.fn{font-size:10px;color:var(--muted-fg);margin-left:1px}
`;
