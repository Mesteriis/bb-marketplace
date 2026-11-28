// Генератор артбордов Commander 2b. Запуск: node src/build.mjs (из docs/design/stage-2b).
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  I, resetPage, shell, tag, dlg, fld, inp, seg, chk, callout, kv, fpRows, FP_A, FP_B,
  PROFILES, CAPS, MATRIX, SIDE_ROWS, NOTES, capCell, MATRIX_CSS, ord, state,
} from "./lib.mjs";

const out = join(dirname(fileURLToPath(import.meta.url)), "..");
const P = Object.fromEntries(PROFILES.map((p) => [p.id, p]));
const emit = (file, html) => writeFileSync(join(out, file), html);

/* ---------- список профилей ---------- */
const protoTag = (p) => `<span class="tag proto">${p.proto}</span>`;
const secretCell = (p) => (p.secret === "set"
  ? `<span class="muted" style="display:inline-flex;gap:6px;align-items:center">${I("key-round", "sm")}задан</span>`
  : tag("warn", "нужен секрет", "key-round"));

function rows(w7, sel) {
  const cols = w7
    ? `<col><col style="width:150px"><col style="width:210px">`
    : `<col style="width:190px"><col style="width:64px"><col><col style="width:236px"><col style="width:124px"><col style="width:64px">`;
  const head = w7
    ? `<th>Имя</th><th>Адресат</th><th>Защита</th>`
    : `<th>Имя</th><th>Тип</th><th>Адресат</th><th>Защита</th><th>Секрет</th><th class="num">Агенты</th>`;
  const body = PROFILES.map((p) => {
    const cur = p.id === sel ? "cur" : "";
    const prot = tag(...p.prot);
    const name = `<div class="namecell">${w7 ? protoTag(p) : ""}<span class="name">${p.id}</span></div>`;
    const target = `<span class="mono">${p.host}:${p.port}</span><span class="sub2" style="margin-left:8px">${p.target}</span>`;
    return w7
      ? `<tr class="${cur}" tabindex="0" data-dc-id="row-${p.id}"><td>${name}</td><td><span class="mono">${p.host}</span></td><td>${prot}</td></tr>`
      : `<tr class="${cur}" tabindex="0" data-dc-id="row-${p.id}"><td>${name}</td><td>${protoTag(p)}</td><td>${target}</td><td>${prot}</td><td>${secretCell(p)}</td><td class="num">${p.agents || "—"}</td></tr>`;
  }).join("");
  return `<table aria-label="Подключения"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

const toolbar = (w7) => `<div class="bar" data-dc-id="toolbar"><div class="field wide" style="min-width:${w7 ? 120 : 200}px">${I("search", "sm")}<span class="ph">Найти подключение</span></div>${seg(["Все", "S3", "WebDAV", "SMB", "FTP"], 0)}</div>`;
const footBar = (extra = "") => `<div class="foot" data-dc-id="foot"><span>6 подключений</span><span>·</span><span class="tone-warn">2 требуют внимания</span><span style="flex:1"></span><span class="tone-good" style="display:inline-flex;gap:6px;align-items:center"><span class="dot"></span>Credential Vault доступен</span>${extra}</div>`;

const CAP_SUM = {
  S3: { n: 9, no: "rename, checksum, watch, trash, permissions" },
  DAV: { n: 9, w: "atomicReplace, seek", no: "checksum, watch, trash, permissions" },
  SMB: { n: 9, w: "atomicReplace, serverSideCopy, permissions", no: "checksum, watch, trash" },
  FTP: { n: 6, w: "stat, seek, checksum, permissions", no: "atomicReplace, serverSideCopy, watch, trash" },
};

function inspector(p, { drawer = false } = {}) {
  const sum = CAP_SUM[p.proto];
  const secret = p.secret === "set"
    ? `<div class="secbox">${I("key-round", "tone-good")}<div class="t"><b style="font-weight:500">Секрет задан</b><span class="sub2">Хранится в Credential Vault · введён ${p.secDate}. Значение не показывается.</span></div></div><div><button class="btn">Заменить…</button></div>`
    : callout("warn", "key-round", "Секрет не задан", "Адресат профиля менялся — прежний секрет сброшен и не отправляется на новый адрес. Подключение невозможно, пока вы не введёте его заново.") + `<div><button class="btn primary">Ввести секрет</button></div>`;
  return `<aside class="insp" data-dc-id="inspector" aria-label="Подключение ${p.id}" ${drawer ? 'style="width:400px;box-shadow:-16px 0 40px rgb(0 0 0/.4);border-left:1px solid var(--border);position:absolute;right:0;top:44px;bottom:0;z-index:4"' : ""}>
<div class="ih"><h2>${protoTag(p)}${p.id}</h2><div class="sub2">${p.host}:${p.port} · ${p.target}</div></div>
<div class="isec"><h3>Адресат</h3>${kv([...p.kv, ...(p.domain ? [["Домен", p.domain]] : []), ["Пользователь", p.user]])}</div>
<div class="isec"><h3>${I("lock", "sm")}Защита</h3>${kv(p.protKv)}${p.proto === "SMB" ? callout("warn", "triangle-alert", "Шифрование не обязательно", "Данные могут идти открыто, а NTLM не доказывает подлинность сервера. Согласие владельца дано; лучше включить «обязательное».") : ""}${p.write ? kv([["Создание файлов", p.write]]) : ""}${p.id === "old-ftp" ? callout("bad", "shield-alert", "Пароль и файлы идут открытым текстом", "Согласие дано владельцем; агент его менять не может.") : ""}</div>
<div class="isec"><h3>${I("key-round", "sm")}Секрет</h3>${secret}</div>
<div class="isec"><h3>${I("bot", "sm")}Доступ агентов</h3><div class="sub2">${p.agents ? `Грантов на профиль: ${p.agents}. Агент видит профиль только по гранту.` : "Грантов нет — агенты профиль не видят."}</div></div>
<div class="isec" data-dc-id="insp-probe"><h3>${I("refresh-cw", "sm")}Проверка</h3>${p.probe ? `<div class="sub2" style="display:flex;gap:6px;align-items:center">${p.probe[0] === "ok" ? tag("good", "успешно", "circle-check") : tag("warn", "с оговоркой", "triangle-alert")}${p.probe[1]} · пробная запись удалена</div>` : `<div class="sub2">Не выполнялась — без секрета проверить нельзя.</div>`}</div>
<div class="isec"><h3>${I("list-checks", "sm")}Возможности</h3><div class="sub2"><b style="color:var(--success);font-weight:500">${sum.n} из 14</b>${sum.w ? ` · условно: <span class="mono">${sum.w}</span>` : ""} · нет: <span class="mono">${sum.no}</span></div><div><button class="btn">Матрица возможностей</button></div></div>
<div class="iacts"><button class="btn">${I("refresh-cw", "sm")}Проверить<span class="kbd">T</span></button><button class="btn">${I("pencil", "sm")}Изменить<span class="kbd">↵</span></button><span style="flex:1"></span><button class="btn">${I("trash-2", "sm")}Удалить</button></div></aside>`;
}

function profilesPage({ w7 = false, sel = "assets-prod", drawer = false } = {}) {
  resetPage();
  const list = `<section class="listcol" data-dc-id="list-col">${toolbar(w7)}<div class="list">${rows(w7, sel)}</div>${footBar()}</section>`;
  const body = w7
    ? `<div class="conn" style="grid-template-columns:1fr">${list}</div>${drawer ? `<div style="position:absolute;inset:44px 0 0 0;background:color-mix(in oklch,black 45%,transparent);z-index:3"></div>${inspector(P[sel], { drawer: true })}` : ""}`
    : `<div class="conn">${list}${inspector(P[sel])}</div>`;
  return shell({ title: "Подключения — Commander", body, w: w7 ? 768 : 1440, w7 });
}
emit("profiles.html", profilesPage());
emit("profiles-768.html", profilesPage({ w7: true, sel: "nas-share" }));
emit("profiles-768-detail.html", profilesPage({ w7: true, sel: "nas-share", drawer: true }));

/* ---------- состояния списка ---------- */
function statesPage() {
  resetPage();
  const frame = (id, title, inner, note) => `<section class="card2" data-dc-id="${id}" style="padding:0;overflow:hidden;height:440px;background:var(--canvas)"><div style="padding:8px 12px;border-bottom:1px solid var(--seam);display:flex;justify-content:space-between;font-size:12px"><b style="font-weight:600">${title}</b><span class="muted">${note}</span></div><div style="flex:1;min-height:0;display:flex;flex-direction:column">${inner}</div></section>`;
  const skel = (n) => Array.from({ length: n }, (_, i) => `<div style="display:grid;grid-template-columns:130px 40px 1fr 140px;gap:16px;align-items:center;height:36px;padding:0 14px;border-bottom:1px solid var(--seam)"><i class="sk" style="width:${90 + (i % 3) * 14}px"></i><i class="sk" style="width:32px"></i><i class="sk" style="width:${180 + (i % 2) * 60}px"></i><i class="sk" style="width:110px"></i></div>`).join("");
  const loading = `<div class="bar" style="padding:8px 12px"><span class="muted" style="display:inline-flex;gap:8px;align-items:center"><span class="spin"></span>Читаю профили…</span></div><div role="status" aria-label="Загрузка списка">${skel(6)}</div><div class="foot" style="margin-top:auto"><span>Credential Vault: проверяю…</span></div>`;
  const empty = `<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;padding:24px"><span style="color:var(--muted-fg)">${I("server", "")}</span><div style="font-size:14px;font-weight:600">Подключений пока нет</div><div class="hint" style="max-width:420px">Добавьте S3, WebDAV, SMB или FTP. Адрес и настройки хранятся в Commander, секрет — в Credential Vault и после ввода не показывается.</div><div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center"><button class="btn primary">Новое подключение<span class="kbd">⌘N</span></button></div><div style="display:flex;gap:6px">${["S3", "WebDAV", "SMB", "FTP"].map((t) => `<button class="btn">${t}</button>`).join("")}</div></div><div class="foot"><span>0 подключений</span><span style="flex:1"></span><span class="tone-good" style="display:inline-flex;gap:6px;align-items:center"><span class="dot"></span>Credential Vault доступен</span></div>`;
  const err = `<div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:12px">${callout("bad", "x-circle", "Не удалось прочитать профили", "База Commander не ответила. Профили не потеряны — они не были изменены. Подключения и задания по ним сейчас недоступны.", `<div style="margin-top:6px;display:flex;gap:6px"><button class="btn primary">Повторить<span class="kbd">R</span></button><button class="btn">Подробности</button></div>`)}<div class="sub2">Код: <span class="mono">internal</span> · повтор безопасен</div></div>`;
  const vault = `<div style="padding:10px 12px 0">${callout("warn", "key-round", "Credential Vault недоступен", "Список виден, но секреты проверить нельзя: подключения не откроются, новые секреты не сохранятся. Ничего не отправлено и не записано.", `<div style="margin-top:6px"><button class="btn">Повторить<span class="kbd">R</span></button></div>`)}</div><div style="padding:0 4px;opacity:.9">${`<table><colgroup><col style="width:150px"><col style="width:60px"><col><col style="width:120px"></colgroup><tbody>${PROFILES.slice(0, 4).map((p) => `<tr><td><span class="name" style="font-weight:500">${p.id}</span></td><td>${protoTag(p)}</td><td><span class="mono">${p.host}:${p.port}</span></td><td>${tag("warn", "секрет: ?", "key-round")}</td></tr>`).join("")}</tbody></table>`}</div><div class="foot" style="margin-top:auto"><span>6 подключений</span><span style="flex:1"></span><span class="tone-warn" style="display:inline-flex;gap:6px;align-items:center"><span class="dot"></span>Credential Vault недоступен</span></div>`;
  const body = `<div style="flex:1;padding:16px;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto auto;gap:16px;align-content:start"><div style="grid-column:1/-1;display:flex;gap:8px;align-items:baseline"><h2 style="font-size:14px;font-weight:600">Список подключений: загрузка, пусто, ошибки</h2><span class="muted" style="font-size:12px">«Заполнено» — на странице «Список профилей»</span></div>${frame("st-loading", "Загрузка", loading, "скелет держит раскладку")}${frame("st-empty", "Пусто", empty, "что пусто, зачем, что делать")}${frame("st-error", "Ошибка чтения", err, "с повтором")}${frame("st-vault", "Vault недоступен", vault, "список виден, секреты — нет")}</div>`;
  return shell({ title: "Подключения: состояния — Commander", body });
}
emit("profiles-states.html", statesPage());

/* ---------- формы профиля ---------- */
const PROTOS = ["S3", "WebDAV", "SMB", "FTP"];
const TEST_NONE = `<span class="sub2" style="display:inline-flex;gap:6px;align-items:center">${I("refresh-cw", "sm")}Проверка не выполнялась</span>`;
const secretField = ({ label = "Секрет", user = "commander-sync", userLabel = "Пользователь", domain = null } = {}) =>
  `<div class="frow" style="grid-template-columns:${domain ? "0.8fr 1fr 1.3fr" : "1fr 1.3fr"}">${domain ? fld("Домен", inp(domain, { label: "Домен" }), "Часть профиля, не секрет.") : ""}${fld(userLabel, inp(user, { label: userLabel }), "Не секрет: в профиле.")}${fld(label, inp("••••••••••••••••••••", { type: "password", label, ph: "Вставьте секрет" }), `Уходит в Credential Vault, обратно не показывается. <span class="mono">${"•".repeat(0)}</span>`)}</div>`;
const windowSection = (kind, proto, date = "", on = false) => {
  const head = `<div class="fsec" data-dc-id="sec-window"><h3>${I("triangle-alert", "sm")}Создание файлов</h3>`;
  const tail = `</div>`;
  if (kind === "atomic") return head + `<div class="secbox">${I("circle-check", "tone-good")}<div class="t"><b style="font-weight:500">Атомарно, подтверждено ${date}</b><span class="sub2">Проба доказала, что ${proto} создаёт файл «только если его нет». Окно проверки не нужно, флажка нет.</span></div></div>` + tail;
  if (kind === "unchecked") return head + `<div class="secbox">${I("triangle-alert", "tone-warn")}<div class="t"><b style="font-weight:500">Не проверено — запись отказана</b><span class="sub2">Пока проба не подтвердила атомарное создание, Commander ничего не создаёт на этом сервере. Нажмите «Проверить подключение».</span></div></div>` + tail;
  return head + `<div class="secbox">${I("triangle-alert", "tone-warn")}<div class="t"><b style="font-weight:500">Проба ${date} не подтвердила атомарное создание</b><span class="sub2">${proto} не гарантирует «создать, только если файла нет». По умолчанию запись отказана.</span></div></div>${chk(on, "<b style='font-weight:600'>Разрешить окно проверки</b>")}<div class="hint ${on ? "warn" : ""}">${on ? "Перед созданием Commander проверит, что файла нет, но между проверкой и записью другой клиент может создать его — тогда он будет перезаписан." : "Без разрешения запись отказана."} Меняете только вы, агент не может.</div>` + tail;
};
const tlsSection = (selected = 0) => `<div class="fsec" data-dc-id="sec-tls"><h3>${I("lock", "sm")}Защита соединения</h3><div class="lockrow">${I("lock", "sm")}<span><b>TLS включён всегда.</b> Отключить проверку сертификата нельзя.</span></div>${fld("Сертификат сервера", seg(["Системные доверенные", "Закрепить отпечаток"], selected), selected === 0 ? "Самоподписанный сертификат принимается только закреплённым отпечатком — его вы подтвердите при первом подключении." : "Отпечаток покажем и попросим подтвердить при первом подключении — до отправки пароля.")}</div>`;
const addrRow = (host, port, extra = "") => `<div class="frow" style="grid-template-columns:1fr 110px">${fld("Сервер", inp(host, { foc: true, label: "Сервер", mono: true }))}${fld("Порт", inp(port, { label: "Порт", mono: true }))}</div>${extra}`;

function formDialog({ id, title, proto, sections, footLeft = TEST_NONE, saveOff = false, w = 720, w7 = false, backdrop, lead }) {
  const nameFld = fld("Название", inp(id, { label: "Название" }), "Видно вам и в панелях. Агенту имя профиля не передаётся.");
  const protoSeg = fld("Протокол", seg(PROTOS, PROTOS.indexOf(proto)));
  const secHtml = typeof sections === "function" ? sections() : sections;
  const body = `<div class="fsec" style="border-top:0;padding-top:6px"><div class="frow" style="grid-template-columns:${w7 ? "1fr" : "1.2fr 1fr"}">${nameFld}${protoSeg}</div></div>${secHtml}`;
  const footer = `<span class="grow" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn lg">${I("refresh-cw", "sm")}Проверить подключение</button>${footLeft}</span><button class="btn lg">Отмена<span class="kbd">Esc</span></button><button class="btn lg primary ${saveOff ? "off" : ""}" ${saveOff ? "disabled aria-disabled=true" : ""}>Сохранить<span class="kbd">↵</span></button>`;
  const overlay = dlg({ id: "form", w, icon: "server", title, lead: lead ?? "Адрес и настройки хранятся в Commander. Секрет — только в Credential Vault.", body, footer });
  return overlay;
}
const withList = (overlay, w7 = false) => {
  const list = `<div class="conn" style="grid-template-columns:${w7 ? "1fr" : "1fr 400px"}"><section class="listcol">${toolbar(w7)}<div class="list">${rows(w7, "assets-prod")}</div>${footBar()}</section>${w7 ? "" : inspector(P["assets-prod"])}</div>`;
  return list + overlay;
};
function formPage(file, { proto, name, sections, saveOff, footLeft, w7 = false, badges = false, extraBody = "", lead, title = "Новое подключение", titleDoc }) {
  resetPage(badges);
  const html = formDialog({ id: name, title, proto, sections: sections(), saveOff, footLeft, w: w7 ? 700 : 720, w7, lead });
  emit(file, shell({ title: titleDoc ?? `${title} ${proto} — Commander`, body: withList(html, w7), w: w7 ? 768 : 1440, w7 }));
}

const s3Sections = ({ host = "s3.example.test", port = "443", bucket = "site-assets", region = "eu-central-1", user = "commander-sync", win = ["atomic", "28.11.2026 14:20"] } = {}) => `<div class="fsec" data-dc-id="sec-addr"><h3>${I("server", "sm")}Адресат</h3>${addrRow(host, port)}<div class="frow" style="grid-template-columns:1fr 1fr">${fld("Бакет", inp(bucket, { label: "Бакет", mono: true }), "Имя бакета, без пути.")}${fld("Регион", inp(region, { label: "Регион", mono: true }), "Для SigV4. Для MinIO — us-east-1.")}</div></div>${tlsSection(0)}<div class="fsec" data-dc-id="sec-access"><h3>${I("key-round", "sm")}Доступ</h3>${secretField({ user, userLabel: "Access key ID", label: "Secret access key" })}</div>${windowSection(win[0], "S3", win[1])}`;
formPage("form-s3.html", { proto: "S3", name: "garage-stand", sections: () => s3Sections({ host: "127.0.0.1", port: "3900", bucket: "commander-test", region: "garage", user: "garage-user", win: ["notconfirmed", "28.11.2026 10:15"] }), footLeft: `<span class="sub2" style="display:inline-flex;gap:6px;align-items:center">${I("triangle-alert", "sm")}Проверено 28.11.2026 10:15 · создание не подтверждено</span>` });

const davSections = () => `<div class="fsec" data-dc-id="sec-addr"><h3>${I("server", "sm")}Адресат</h3>${addrRow("dav.example.test", "443")}${fld("Корень", inp("/files/alex/docs", { label: "Корень", mono: true }), "Каталог на сервере, выше которого Commander не поднимется. Другой корень — это другой адресат.")}</div>${tlsSection(0)}<div class="fsec" data-dc-id="sec-access"><h3>${I("key-round", "sm")}Доступ</h3>${secretField({ user: "alex", userLabel: "Пользователь", label: "Пароль или токен" })}</div>${windowSection("notconfirmed", "WebDAV", "28.11.2026 09:05")}`;
formPage("form-webdav.html", { proto: "WebDAV", name: "docs-webdav", sections: davSections, footLeft: `<span class="tone-good" style="display:inline-flex;gap:6px;align-items:center;font-size:12px">${I("circle-check", "sm")}Проверено 28.11.2026 09:05 · <a style="text-decoration:underline">возможности определены</a> · пробный файл удалён</span>` });

const smbSections = () => `<div class="fsec" data-dc-id="sec-addr"><h3>${I("server", "sm")}Адресат</h3>${addrRow("nas.example.test", "445")}${fld("Share", inp("backup", { label: "Share", mono: true }))}</div><div class="fsec" data-dc-id="sec-protect"><h3>${I("lock", "sm")}Защита соединения</h3><div class="lockrow">${I("lock", "sm")}<span><b>Подпись SMB обязательна.</b> Без подписи Commander не подключится; SMB1 не поддерживается.</span></div>${fld("Шифрование данных", seg(["Обязательное", "Желательное"], 1, "warn"), "«Обязательное» — SMB3: сервер без шифрования будет отклонён. «Желательное» — шифруем, если сервер умеет.")}${callout("warn", "triangle-alert", "Желательное шифрование: данные могут идти открыто", "Если сервер не шифрует, файлы пройдут по сети в открытом виде, а NTLM не доказывает, что это именно ваш сервер. Подпись защищает от подмены пакетов, но не от чтения. Профиль будет помечен предупреждением.", `<div style="margin-top:8px">${chk(false, "<b style='font-weight:600'>Я понимаю риск и разрешаю передачу без шифрования, если сервер не шифрует</b>")}</div><span class="sub2">Согласие ставите только вы, здесь; агент и CLI его не меняют. Без согласия «Желательное» не сохранится.</span>`)}</div><div class="fsec" data-dc-id="sec-access"><h3>${I("key-round", "sm")}Доступ</h3>${secretField({ user: "backup-rw", userLabel: "Пользователь", label: "Пароль", domain: "WORKGROUP" })}</div>${windowSection("atomic", "SMB", "27.11.2026 20:11")}`;
formPage("form-smb.html", { proto: "SMB", name: "nas-share", sections: smbSections, saveOff: true, footLeft: `<span class="hint warn" style="display:inline-flex;gap:6px;align-items:center">${I("triangle-alert", "sm")}Отметьте согласие, чтобы сохранить</span>` });

const ftpSections = () => `<div class="fsec" data-dc-id="sec-addr"><h3>${I("server", "sm")}Адресат</h3>${addrRow("ftp.example.test", "21")}${fld("Корень", inp("/", { label: "Корень", mono: true }), "Каталог, выше которого Commander не поднимется.")}</div><div class="fsec" data-dc-id="sec-protect"><h3>${I("lock", "sm")}Шифрование</h3>${fld("TLS", seg(["Явный (STARTTLS)", "Неявный (FTPS)", "Без шифрования"], 2, "bad"), "Явный — порт 21 переходит на TLS командой; неявный — TLS с первого байта, обычно порт 990. Канал данных шифруется так же.")}${callout("bad", "shield-alert", "Пароль и файлы пойдут открытым текстом", "Любой в сети между вами и сервером сможет прочитать логин, пароль и содержимое и подменить данные. Включайте только для сети, которой вы доверяете.", `<div style="margin-top:6px">${chk(false, "<b style='font-weight:600'>Я понимаю риск и разрешаю передачу без шифрования для этого подключения</b>")}</div><span class="sub2">Согласие ставите только вы, здесь. Агент и CLI от его имени изменить его не могут. Без согласия профиль не сохранится.</span>`)}</div><div class="fsec" data-dc-id="sec-access"><h3>${I("key-round", "sm")}Доступ</h3>${secretField({ user: "legacy", userLabel: "Пользователь", label: "Пароль" })}</div>${windowSection("unchecked", "FTP")}`;
formPage("form-ftp.html", { proto: "FTP", name: "old-ftp", sections: ftpSections, saveOff: true, footLeft: `<span class="hint warn" style="display:inline-flex;gap:6px;align-items:center">${I("triangle-alert", "sm")}Отметьте согласие, чтобы сохранить</span>` });
formPage("form-ftp-768.html", { proto: "FTP", name: "old-ftp", sections: ftpSections, saveOff: true, w7: true, footLeft: `<span class="hint warn" style="display:inline-flex;gap:6px;align-items:center">${I("triangle-alert", "sm")}Отметьте согласие, чтобы сохранить</span>` });

/* ---------- ввод секрета ---------- */
function secretPage() {
  resetPage();
  const cell = (id, title, note, inner) => `<section class="card2" data-dc-id="${id}"><h3>${title}<span class="muted" style="font-weight:400;margin-left:auto">${note}</span></h3>${inner}</section>`;
  const lab = (t) => `<label class="lbl" style="display:block;margin-bottom:5px">${t}</label>`;
  const c1 = cell("sec-empty", "1 · Пусто", "новый профиль", `<div>${lab("Secret access key")}${inp("", { ph: "Вставьте секрет", type: "password", foc: true, label: "Secret access key" })}</div><div class="hint">Уходит в Credential Vault и больше не показывается. Не попадает в базу Commander, логи, задания и ответы агенту.</div><div style="display:flex;gap:6px"><button class="btn primary off" disabled>Сохранить секрет</button></div>`);
  const c2 = cell("sec-typed", "2 · Введён", "маскирован", `<div>${lab("Secret access key")}${inp("••••••••••••••••••••••••••••••••••••••••", { type: "password", foc: true, label: "Secret access key" })}</div><div class="hint">40 символов. Значение скрыто целиком — ни начала, ни конца не показываем. Сверьте длину и сохраните.</div><div style="display:flex;gap:6px"><button class="btn primary">Сохранить секрет<span class="kbd">↵</span></button><button class="btn">Очистить</button></div>`);
  const c3 = cell("sec-saving", "3 · Сохраняю", "поле заблокировано", `<div>${lab("Secret access key")}${inp("••••••••••••••••••••••••••••••••••••••••", { type: "password", ro: true, label: "Secret access key" })}</div><div class="hint" role="status" style="display:flex;gap:8px;align-items:center"><span class="spin"></span>Передаю в Credential Vault…</div><div style="display:flex;gap:6px"><button class="btn primary off" disabled>Сохранить секрет</button><button class="btn">Отмена<span class="kbd">Esc</span></button></div>`);
  const c4 = cell("sec-vault-error", "4 · Vault недоступен", "ничего не записано", `<div>${lab("Secret access key")}${inp("••••••••••••••••••••••••••••••••••••••••", { type: "password", err: true, label: "Secret access key" })}</div>${callout("bad", "x-circle", "Секрет не сохранён", "Credential Vault не ответил. Профиль не изменён, секрет нигде не записан. Поле осталось заполненным — повторите.")}<div style="display:flex;gap:6px"><button class="btn primary">Повторить<span class="kbd">↵</span></button><button class="btn">Очистить</button></div>`);
  const c5 = cell("sec-set", "5 · Задан", "значение не показывается", `<div class="secbox">${I("key-round", "tone-good")}<div class="t"><b style="font-weight:500">Секрет задан</b><span class="sub2">Хранится в Credential Vault · введён 27.11.2026 18:05. Прочитать его из Commander нельзя — только заменить.</span></div></div><div style="display:flex;gap:6px"><button class="btn">Заменить…</button><button class="btn danger">${I("trash-2", "sm")}Удалить секрет</button></div><div class="hint">Удаление секрета отключит профиль до нового ввода; права агентов сохранятся.</div>`);
  const c6 = cell("sec-reset", "6 · Сброшен", "после смены адресата", `${callout("warn", "key-round", "Секрет сброшен", "Адресат профиля изменён. Прежний секрет не будет отправлен на новый адрес — введите его заново.")}<div>${lab("Secret access key")}${inp("", { ph: "Вставьте секрет для нового адресата", type: "password", label: "Secret access key" })}</div><div style="display:flex;gap:6px"><button class="btn primary off" disabled>Сохранить секрет</button></div>`);
  const body = `<div style="flex:1;padding:16px 20px;display:flex;flex-direction:column;gap:14px;overflow:hidden"><div style="display:flex;align-items:baseline;gap:10px"><h2 style="font-size:14px;font-weight:600">Ввод секрета — состояния поля</h2><span class="muted" style="font-size:12px">одно поле в форме профиля и в инспекторе «Ввести секрет / Заменить…»</span></div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px">${c1}${c2}${c3}${c4}${c5}${c6}</div><div class="card2" data-dc-id="sec-flow"><h3>${I("arrow-right-left", "sm")}Путь секрета</h3><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px"><span class="tag">поле ввода</span>${I("chevron-right", "sm")}<span class="tag info">Credential Vault: запись</span>${I("chevron-right", "sm")}<span class="tag">в профиле — только ссылка <span class="mono">secretRef</span></span>${I("chevron-right", "sm")}<span class="tag info">при подключении: приватный ответ Vault</span></div><div class="hint">Кто именно читает значение при подключении — сервер Commander или helper — решает ADR 0003 (задача 4); на экране это ничего не меняет.</div></div><div class="card2" data-dc-id="sec-rules" style="flex-direction:row;gap:28px"><div style="flex:1"><h3>${I("lock", "sm")}Правила поля</h3><ul class="hint" style="padding-left:16px;margin-top:6px;display:flex;flex-direction:column;gap:3px"><li>Тип <span class="mono">password</span>, автозаполнение браузера выключено; вставка из буфера работает.</li><li>Значения нет в DOM после сохранения: поле очищается, показывается только состояние «задан».</li><li>Кнопки «показать пароль» нет — прочитать секрет обратно нельзя нигде, в том числе при вводе.</li></ul></div><div style="flex:1"><h3>${I("bot", "sm")}Чего нет в других местах</h3><ul class="hint" style="padding-left:16px;margin-top:6px;display:flex;flex-direction:column;gap:3px"><li>Секрет не попадает в базу Commander, ответы RPC, ошибки, логи, задания и ответы агенту.</li><li>Агент секретов не вводит и не читает; профиль для него — только гранты.</li><li>При ошибке показываем код и состояние, но не значение и не его фрагмент.</li></ul></div></div></div>`;
  emit("secret-input.html", shell({ title: "Ввод секрета — Commander", body }));
}
secretPage();

/* ---------- закрепление TLS-отпечатка ---------- */
function certCard() {
  return `<div class="card2" data-dc-id="cert"><dl class="certgrid"><dt>Адрес</dt><dd class="mono">127.0.0.1:9000 · minio-stand</dd><dt>Тема</dt><dd class="mono">CN=minio.stand.test</dd><dt>Издатель</dt><dd><span class="mono">CN=minio.stand.test</span> ${tag("warn", "самоподписанный", "triangle-alert")}</dd><dt>Действует</dt><dd>с 20.11.2026 до 20.11.2027</dd><dt>Имена</dt><dd class="mono">minio.stand.test, 127.0.0.1</dd><dt>SHA-256 листа</dt><dd>${fpRows(FP_A)}</dd></dl></div>`;
}
function pinFirst(w7) {
  resetPage();
  const body = `<div class="fsec" style="border-top:0">${callout("good", "lock", "Учётные данные ещё не отправлялись", "Отпечаток проверяется до логина: пароль уйдёт на сервер только после вашего подтверждения.")}${certCard()}<div class="fld" data-dc-id="pin-compare"><label>Сверить с отпечатком от администратора <span class="muted">(необязательно)</span></label>${inp("", { ph: "Вставьте отпечаток SHA-256 — сравним по байтам", mono: true, label: "Отпечаток для сверки", foc: true })}<div class="hint">Закрепляется сертификат самого сервера (лист), а не центр сертификации — так же для FTPS. Совпадение покажем здесь же; без сверки закрепляйте только в сети, которой доверяете.</div></div></div>`;
  const footer = `<span class="grow hint">Позже отпечаток меняет только владелец. Если сертификат изменится — отказ <span class="mono">tls_rejected</span>, до пароля дело не дойдёт.</span><button class="btn lg">Отмена<span class="kbd">Esc</span></button><button class="btn lg primary">Закрепить и подключиться<span class="kbd">↵</span></button>`;
  const html = dlg({ id: "pin-first", w: w7 ? 700 : 720, icon: "hash", title: "Закрепить сертификат сервера?", lead: "Первое подключение к minio-stand: сервер предъявил сертификат, которому нет доверия по умолчанию.", body, footer });
  const list = `<div class="conn" style="grid-template-columns:${w7 ? "1fr" : "1fr 400px"}"><section class="listcol">${toolbar(w7)}<div class="list">${rows(w7, "minio-stand")}</div>${footBar()}</section>${w7 ? "" : inspector(P["minio-stand"])}</div>`;
  return shell({ title: "Закрепить сертификат — Commander", body: list + html, w: w7 ? 768 : 1440, w7 });
}
emit("tls-pin-first.html", pinFirst(false));

function pinChanged(w7) {
  resetPage();
  const body = `<div class="fsec" style="border-top:0">${callout("bad", "shield-alert", "Подключение отклонено — пароль не отправлялся", "Сертификат сервера не совпал с закреплённым отпечатком. Проверка идёт до логина, поэтому учётные данные остались у вас. Задания по этому подключению остановлены.")}<div style="display:grid;grid-template-columns:${w7 ? "1fr" : "1fr 1fr"};gap:12px"><div class="card2" data-dc-id="pinned"><h3>${I("lock", "sm")}Закреплён (лист) ${tag("good", "доверенный")}</h3><div class="sub2">28.11.2026 11:40 · вы</div>${fpRows(FP_A, FP_B)}</div><div class="card2" data-dc-id="presented" style="border-color:color-mix(in oklch,var(--destructive) 40%,var(--canvas))"><h3>${I("shield-alert", "sm", )}Предъявлен сейчас (лист) ${tag("bad", "не совпал")}</h3><div class="sub2">127.0.0.1:9000 · только что</div>${fpRows(FP_B, FP_A)}</div></div><div class="hint" style="display:flex;gap:6px;align-items:flex-start">${I("triangle-alert", "sm")}<span>Так бывает при законном перевыпуске сертификата, замене сервера или подмене на пути. Сначала узнайте у администратора, какой отпечаток правильный.</span></div></div><div class="fsec" data-dc-id="pin-replace"><h3>${I("hash", "sm")}Закрепить новый отпечаток</h3><div class="hint">Только владелец и только вручную. После замены прежний отпечаток перестанет работать.</div>${chk(false, "Я сверил новый отпечаток с администратором сервера")}<div><button class="btn danger off" disabled>Закрепить новый отпечаток</button></div></div>`;
  const footer = `<span class="grow hint">Код: <span class="mono">tls_rejected</span></span><button class="btn lg">Открыть профиль</button><button class="btn lg primary">Закрыть<span class="kbd">Esc</span></button>`;
  const html = dlg({ id: "pin-changed", w: w7 ? 700 : 760, icon: "shield-alert", tone: "bad", title: "Сертификат сервера изменился", lead: "minio-stand · 127.0.0.1:9000", body, footer });
  const list = `<div class="conn" style="grid-template-columns:${w7 ? "1fr" : "1fr 400px"}"><section class="listcol">${toolbar(w7)}<div class="list">${rows(w7, "minio-stand")}</div>${footBar()}</section>${w7 ? "" : inspector(P["minio-stand"])}</div>`;
  return shell({ title: "Сертификат изменился — Commander", body: list + html, w: w7 ? 768 : 1440, w7 });
}
emit("tls-pin-changed.html", pinChanged(false));
emit("tls-pin-changed-768.html", pinChanged(true));
emit("tls-pin-first-768.html", pinFirst(true));

/* ---------- смена адресата ---------- */
function retarget(w7) {
  resetPage();
  const diff = `<div class="fsec" style="border-top:0"><h3>Что меняется</h3><table aria-label="Изменения адресата" style="table-layout:auto"><thead><tr><th style="padding-left:0">Поле</th><th>Было</th><th>Станет</th></tr></thead><tbody><tr><td style="padding-left:0;height:30px">Сервер</td><td class="mono muted">s3.example.test:443</td><td class="mono muted">s3.example.test:443 · не менялся</td></tr><tr><td style="padding-left:0;height:30px"><b style="font-weight:600">Бакет</b></td><td class="mono tone-warn" style="text-decoration:line-through">site-assets</td><td class="mono" style="color:var(--success)">site-assets-staging</td></tr></tbody></table></div>`;
  const cons = `<div class="fsec" data-dc-id="retarget-effects"><h3>${I("triangle-alert", "sm")}Это другой адресат — последствия</h3><div style="display:flex;flex-direction:column;gap:10px">
<div class="secbox">${I("key-round", "tone-warn")}<div class="t"><b style="font-weight:500">Секрет сбросится</b><span class="sub2">Прежний секрет не отправится на новый адрес. Введите его заново — до этого подключение невозможно.</span></div></div>
<div class="secbox">${I("bot", "tone-warn")}<div class="t"><b style="font-weight:500">Права агентов отзовутся: 2 гранта</b><span class="sub2">Включая грант «все endpoints» — он перестанет действовать на этот профиль, пока вы не разрешите заново.</span></div></div>
<div class="secbox">${I("list-checks", "tone-warn")}<div class="t"><b style="font-weight:500">Подтверждённые планы не запустятся: 1 план</b><span class="sub2">Отказ <span class="mono">changed_since_plan</span> — составьте план заново.</span></div></div></div></div>`;
  const footer = `<span class="grow hint">Отменить нельзя: секрет и гранты придётся задавать заново.</span><button class="btn lg primary">Не менять<span class="kbd">Esc</span></button><button class="btn lg danger">Сменить адресат и сбросить секрет</button>`;
  const html = dlg({ id: "retarget", w: w7 ? 700 : 720, icon: "triangle-alert", tone: "warn", title: "Сменить адресат профиля assets-prod?", lead: "Хост, порт, бакет, share или корень — это адресат. Данные доступа привязаны к нему, поэтому новый адрес начинается с чистого листа.", body: diff + cons, footer });
  const list = `<div class="conn" style="grid-template-columns:${w7 ? "1fr" : "1fr 400px"}"><section class="listcol">${toolbar(w7)}<div class="list">${rows(w7, "assets-prod")}</div>${footBar()}</section>${w7 ? "" : inspector(P["assets-prod"])}</div>`;
  return shell({ title: "Смена адресата — Commander", body: list + html, w: w7 ? 768 : 1440, w7 });
}
emit("retarget.html", retarget(false));
emit("retarget-768.html", retarget(true));

/* ---------- матрица возможностей ---------- */
function capabilities(w7) {
  resetPage();
  const protos = ["S3", "DAV", "SMB", "FTP"];
  const names = { S3: "S3", DAV: "WebDAV", SMB: "SMB", FTP: "FTP / FTPS" };
  const prof = { S3: "assets-prod", DAV: "docs-webdav", SMB: "nas-share", FTP: "media-ftps" };
  const colw = w7 ? 92 : 150;
  const thead = `<tr><th style="width:${w7 ? 200 : 260}px">Возможность</th>${protos.map((k) => `<th style="width:${colw}px">${names[k]}<div class="sub2" style="font-weight:400">${prof[k]}</div></th>`).join("")}</tr>`;
  const short7 = { checksum: "Сумма на сервере", serverSideCopy: "Копия на сервере" };
  const capRows = CAPS.map(([id, label0]) => { const label = w7 && short7[id] ? short7[id] : label0; return `<tr><td><span>${label}</span> <span class="mono muted">${id}</span></td>${protos.map((k) => `<td>${capCell(MATRIX[k][id])}</td>`).join("")}</tr>`; }).join("");
  const sideRows = SIDE_ROWS.map(([label, vals]) => `<tr><td>${label}</td>${protos.map((k) => { const [t, text0, n] = vals[k]; const text = w7 ? ({ "если сервер отдаёт": "если отдаёт", "1 мин или 1 с": "1 мин / 1 с" }[text0] ?? text0) : text0; return `<td><span class="cap ${t}" style="font-size:${w7 ? 11 : 12}px">${text}${n ? `<sup class="fn">${n}</sup>` : ""}</span></td>`; }).join("")}</tr>`).join("");
  const notes = Object.entries(NOTES).map(([n, t]) => `<li value="${n}">${t}</li>`).join("");
  const matrix = `<div class="card2" data-dc-id="matrix" style="padding:0;overflow:hidden"><table aria-label="Матрица возможностей" style="table-layout:fixed"><thead>${thead}</thead><tbody>${capRows}<tr><th colspan="5" style="background:var(--sidebar);height:26px">Сверка и время</th></tr>${sideRows}</tbody></table></div>`;
  const right = `<aside class="card2" data-dc-id="explain" style="align-self:start;background:var(--sidebar)"><h3>${I("list-checks", "sm")}Что значит «нет»</h3><div class="hint">Планировщик не строит план, а раннер не стартует шаг, если возможности нет. Ответ — <span class="mono">unsupported</span> с причиной <span class="mono">capability_&lt;имя&gt;</span>.</div><div class="callout"><span style="display:contents">${I("hash")}</span><div class="t"><b>Пример: S3 и rename</b><span>Пакетное переименование на S3 отказывает с <span class="mono">capability_rename</span>. Перемещение работает: копия, затем удаление источника — только после подтверждённой публикации цели.</span></div></div><div class="hint"><b style="color:var(--warning);font-weight:500">Условно</b> — возможность есть, если сервер даёт нужное; определяется при «Проверить подключение» и объявляется, только если доказана.</div><div class="hint">Макет: значения — гипотеза до ADR 0003 (задача 4); итоговая матрица берётся из ADR.</div></aside>`;
  const body = `<div style="flex:1;display:flex;flex-direction:column;min-height:0;overflow:hidden"><div class="bar"><h2 style="font-size:14px;font-weight:600">Матрица возможностей</h2><span class="sub2">значения определяются по подключению и показывают, что Commander разрешит</span><span style="flex:1"></span><button class="btn">${I("refresh-cw", "sm")}Проверить все<span class="kbd">T</span></button></div><div style="padding:14px 16px;display:grid;grid-template-columns:${w7 ? "1fr" : "1fr 300px"};gap:14px;align-items:start;min-height:0">${matrix}${w7 ? "" : right}</div><div style="padding:0 16px 10px;display:flex;flex-direction:column;gap:6px;overflow:hidden"><h3 style="font-size:12px;font-weight:600">Сноски</h3><ol class="hint" style="padding-left:20px;columns:${w7 ? 1 : 2};column-gap:28px;font-size:${w7 ? 11 : 12}px;line-height:${w7 ? 1.3 : 1.35}">${notes}</ol></div></div>`;
  return shell({ title: "Возможности — Commander", body, w: w7 ? 768 : 1440, w7, extraCss: MATRIX_CSS + `td{height:${w7 ? 30 : 32}px}` });
}
emit("capabilities.html", capabilities(false));
emit("capabilities-768.html", capabilities(true));

/* ---------- отказы ---------- */
function panesBase(rightInner, rightLabel, jobs) {
  const leftRows = ["build", "images", "archive-2026-10.tar.gz", "hero-1440.webp", "manifest.json", "README.md"].map((n, i) => `<tr class="${i === 0 ? "cur" : ""}"><td><div class="namecell">${I(n.includes(".") ? "file" : "folder", "sm")}<span class="name" style="font-weight:400">${n}</span></div></td><td class="num">${n.includes(".") ? "412 КБ" : "&lt;DIR&gt;"}</td><td class="num">27.11.2026 09:12</td></tr>`).join("");
  const addr = (crumbs) => `<div class="addr" style="height:34px;display:flex;align-items:center;gap:8px;padding:0 10px;border:1px solid var(--border);border-radius:8px;font-size:13px">${crumbs}</div>`;
  const left = `<section class="listcol" style="border-right:1px solid var(--seam)"><div style="padding:12px 12px 8px;display:flex;flex-direction:column;gap:8px"><div class="sub2" style="display:flex;gap:6px;align-items:center">${I("laptop", "sm")}MacBook Pro · Локально · Чтение и запись</div>${addr(`<span class="muted">/ Users / alex / work /</span><b style="font-weight:500">build</b>`)}</div><div class="list"><table style="table-layout:fixed"><colgroup><col><col style="width:90px"><col style="width:140px"></colgroup><thead><tr><th>Имя</th><th class="num">Размер</th><th class="num">Изменён</th></tr></thead><tbody>${leftRows}</tbody></table></div></section>`;
  const right = `<section class="listcol" style="border-right:1px solid var(--seam)"><div style="padding:12px 12px 8px;display:flex;flex-direction:column;gap:8px">${rightLabel}${addr(`<span class="muted">/</span><b style="font-weight:500">${rightInner.crumb}</b>`)}</div><div class="list" style="padding:12px">${rightInner.body}</div></section>`;
  const queue = `<aside class="insp" style="border-left:0" data-dc-id="queue"><h2 style="font-size:12px;font-weight:600;padding:14px 16px 8px;display:flex;gap:8px;align-items:center">${I("list-checks", "sm")}Очередь</h2>${jobs}</aside>`;
  return `<div class="conn" style="grid-template-columns:1fr 1fr 330px">${left}${right}${queue}</div>`;
}
const jobCard = (icon, tone, title, sub, line, acts = "") => `<div style="padding:10px 16px;border-top:1px solid var(--seam);display:flex;flex-direction:column;gap:6px"><div style="display:flex;gap:8px;align-items:flex-start">${I(icon, `tone-${tone}`)}<span style="line-height:1.35">${title}</span></div><div class="sub2">${sub}</div>${line}<div style="display:flex;gap:6px">${acts}</div></div>`;

function refusalTls() {
  resetPage();
  const rightLabel = `<div class="sub2" style="display:flex;gap:6px;align-items:center">${I("server", "sm")}minio-stand · S3 · ${tag("bad", "отказ", "shield-alert")}</div>`;
  const rb = { crumb: "commander-test", body: callout("bad", "shield-alert", "Подключение отклонено: сертификат не совпал", "Сервер предъявил сертификат, отличный от закреплённого. Пароль не отправлялся. Панель не показывает файлы, пока вы не проверите сертификат.", `<span class="mono sub2">tls_rejected</span><div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap"><button class="btn primary">Показать сертификат</button><button class="btn">Повторить<span class="kbd">R</span></button><button class="btn">Открыть профиль</button></div>`) };
  const jobs = jobCard("x-circle", "bad", "Копирование · 14 файлов → minio-stand", "tls_rejected · 0 байт передано, запись не начата", `<div class="progress" style="height:4px;border-radius:2px;background:var(--muted)"></div>`, `<button class="btn">Повторить</button><button class="btn">Убрать</button>`)
    + jobCard("x-circle", "bad", "Синхронизация · build → minio-stand", "tls_rejected · ничего не изменено", "", `<button class="btn">Убрать</button>`);
  const body = panesBase(rb, rightLabel, jobs) + `<div class="actbar" style="height:44px;border-top:1px solid var(--seam);display:flex;align-items:center;gap:6px;padding:0 12px"><button class="btn">${I("eye", "sm")}Просмотр<span class="kbd">F3</span></button><button class="btn">${I("copy", "sm")}Копировать<span class="kbd">F5</span></button><button class="btn">${I("move", "sm")}Переместить<span class="kbd">F6</span></button></div>`;
  emit("refusal-tls.html", shell({ title: "Отказ tls_rejected — Commander", body, head: `<header class="pagehead"><h1>Commander</h1><span style="flex:1"></span><span class="chip ghost">Tab — другая панель</span></header>` }));
}
refusalTls();

function refusalCap() {
  resetPage();
  const rightLabel = `<div class="sub2" style="display:flex;gap:6px;align-items:center">${I("server", "sm")}assets-prod · S3 · Чтение и запись</div>`;
  const keys = ["hero-1440.webp", "hero-768.webp", "manifest.json", "styles.css", "app.js"].map((n) => `<tr><td><div class="namecell">${I("file", "sm")}<span class="name" style="font-weight:400">${n}</span></div></td><td class="num">1,2 МБ</td></tr>`).join("");
  const rb = { crumb: "site-assets", body: `<table style="table-layout:fixed"><colgroup><col><col style="width:80px"></colgroup><tbody>${keys}</tbody></table>` };
  const jobs = jobCard("x-circle", "bad", "Переименование · 12 файлов на assets-prod", "failed · unsupported / capability_rename — возможность пропала после плана; ничего не записано", "", `<button class="btn">Убрать</button>`);
  const items = ["hero-1440.webp → hero-1440@2x.webp", "hero-768.webp → hero-768@2x.webp", "manifest.json → manifest.v2.json", "styles.css → styles.v2.css", "app.js → app.v2.js"].map((t) => `<tr><td class="mono">${t}</td><td style="width:210px">${tag("warn", "unsupported · capability_rename")}</td></tr>`).join("");
  const dbody = `<div class="fsec" style="border-top:0">${callout("warn", "triangle-alert", "На этом хранилище переименование недоступно", "S3 не умеет атомарно переименовывать объекты, поэтому Commander не объявляет такую возможность и не строит план. Ни один файл не затронут.")}<table aria-label="Элементы плана" style="table-layout:fixed"><colgroup><col><col style="width:230px"></colgroup><thead><tr><th>Элемент (первые 5 из 12)</th><th>Причина</th></tr></thead><tbody>${items}</tbody></table><div class="hint">Что можно: <b style="font-weight:500">переместить</b> — это копия, затем удаление источника после подтверждённой записи цели; или переименовать на локальной стороне и скопировать.</div><div class="hint">Агент получает тот же код и причину — без адреса профиля и путей.</div></div>`;
  const footer = `<span class="grow hint">План не построен · <span class="mono">unsupported</span></span><button class="btn lg">Открыть матрицу возможностей</button><button class="btn lg primary">Закрыть<span class="kbd">Esc</span></button>`;
  const html = dlg({ id: "cap-refusal", w: 700, icon: "triangle-alert", tone: "warn", title: "Переименование пачкой недоступно", lead: "Источник: assets-prod · шаблон «добавить @2x»", body: dbody, footer });
  const body = panesBase(rb, rightLabel, jobs);
  emit("refusal-capability.html", shell({ title: "Отказ capability_rename — Commander", body: body + html, head: `<header class="pagehead"><h1>Commander</h1><span style="flex:1"></span><span class="chip ghost">Tab — другая панель</span></header>` }));
}
refusalCap();

/* ---------- клавиатура ---------- */
function keyboard() {
  resetPage(true);
  const html = formDialog({ id: "assets-prod", title: "Новое подключение", proto: "S3", sections: s3Sections, w: 720 });
  const sc = (rows) => rows.map(([k, t]) => `<div class="kv" style="align-items:center"><span style="color:var(--fg)">${t}</span><b>${k.split(" ").map((x) => `<span class="kbd" style="margin-left:3px">${x}</span>`).join("")}</b></div>`).join("");
  const side = `<aside class="card2" data-dc-id="shortcuts" style="position:absolute;right:16px;top:60px;width:580px;z-index:6;background:var(--canvas);box-shadow:0 18px 48px rgb(0 0 0/.5);border-color:var(--border)" role="dialog" aria-label="Клавиши"><h3 style="font-size:13px">${I("keyboard", "sm")}Клавиши · Подключения <span class="muted" style="font-weight:400;margin-left:auto">? — открыть · Esc — закрыть</span></h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:16px"><div style="display:flex;flex-direction:column;gap:6px"><b style="font-size:12px">Список</b>${sc([["↑ ↓", "Строка (или j / k)"], ["↵", "Изменить"], ["⌘N", "Новое подключение"], ["T", "Проверить"], ["⌘⌫", "Удалить…"], ["/", "Поиск"], ["Ctrl+F", "Открыть подключения"]])}</div><div style="display:flex;flex-direction:column;gap:6px"><b style="font-size:12px">Форма и диалоги</b>${sc([["Tab", "Дальше по порядку 1–9"], ["← →", "Переключатель протокола и TLS"], ["↵", "Сохранить"], ["Esc", "Отмена"], ["Пробел", "Флажок согласия"], ["⌘T", "Проверить подключение"]])}</div></div><div class="hint">Однобуквенные клавиши молчат в поле ввода. В диалогах опасного действия <span class="kbd">↵</span> нажимает «Не менять», а не «Сменить» / «Удалить». Фокус при открытии — первое поле; при закрытии возвращается на кнопку или строку.</div><div class="card2" style="background:var(--sidebar)"><h3>Заголовок окна</h3><div class="kv"><span>Список</span><b class="mono">Подключения — Commander</b></div><div class="kv"><span>Нужен секрет</span><b class="mono">(1) Подключения: нужен секрет — Commander</b></div><div class="kv"><span>Форма</span><b class="mono">Новое подключение S3 — Commander</b></div><div class="kv"><span>Проверка идёт</span><b class="mono">Проверяю… Подключения — Commander</b></div><div class="kv"><span>Отказ TLS</span><b class="mono">tls_rejected Подключения — Commander</b></div></div></aside>`;
  const list = `<div class="conn"><section class="listcol">${toolbar(false)}<div class="list">${rows(false, "assets-prod")}</div>${footBar()}</section>${inspector(P["assets-prod"])}</div>`;
  emit("keyboard.html", shell({ title: "Клавиши — Commander", body: list + html.replace('<div class="scrim" data-dc-id="scrim">', '<div class="scrim" data-dc-id="scrim" style="justify-content:flex-start;padding-left:24px">') + side }));
}
keyboard();


/* ---------- выбор endpoint: «Добавить подключение» ---------- */
function endpointPicker() {
  resetPage();
  const rightLabel = `<div class="sub2" style="display:flex;gap:6px;align-items:center">${I("server", "sm")}test-sftp · SFTP · Чтение и запись ${I("chevron-down", "sm")}</div>`;
  const rb = { crumb: "srv / www", body: "" };
  const item = (icon, name, sub, extra = "", cur = false) => `<div role="option" tabindex="0" ${cur ? 'aria-selected="true"' : ""} style="display:flex;align-items:center;gap:8px;height:30px;padding:0 10px;border-radius:6px;${cur ? "background:var(--cursor)" : ""}">${I(icon, "sm")}<span style="font-weight:500">${name}</span><span class="sub2">${sub}</span><span style="flex:1"></span>${extra}</div>`;
  const grp = (t) => `<div class="lbl" style="padding:8px 10px 2px;font-weight:600">${t}</div>`;
  const pop = `<div role="listbox" aria-label="Выбор endpoint" data-dc-id="endpoint-picker" class="card2" style="position:absolute;left:592px;top:92px;width:420px;padding:6px;z-index:6;background:var(--canvas);box-shadow:0 18px 48px rgb(0 0 0/.5)"><div class="field" style="margin:2px 2px 6px">${I("search", "sm")}<span class="ph">Найти endpoint</span></div>${grp("Устройства")}${item("laptop", "MacBook Pro", "локально")}${item("server", "test-sftp", "SFTP", tag("info", "здесь"), true)}${grp("Подключения")}${item("server", "assets-prod", "S3", tag("proto", "S3"))}${item("server", "minio-stand", "S3", tag("info", "отпечаток", "hash"))}${item("server", "docs-webdav", "WebDAV", tag("proto", "DAV"))}${item("server", "nas-share", "SMB", tag("warn", "шифрование желательное"))}${item("server", "old-ftp", "FTP", tag("bad", "без шифрования"))}${item("server", "media-ftps", "FTPS", tag("warn", "нужен секрет", "key-round"))}<div style="border-top:1px solid var(--seam);margin:6px -6px 0;padding:6px 6px 0">${item("copy-plus", "Добавить подключение…", "S3, WebDAV, SMB, FTP", `<span class="kbd">⌘N</span>`)}${item("list-checks", "Управлять подключениями…", "", `<span class="kbd">Ctrl+F</span>`)}</div></div>`;
  const body = panesBase(rb, rightLabel, jobCard("list-checks", "info", "Очередь пуста", "Заданий нет", ""));
  emit("endpoint-picker.html", shell({ title: "Выбор endpoint — Commander", body: body + pop, head: `<header class="pagehead"><h1>Commander</h1><span style="flex:1"></span><span class="chip ghost">Tab — другая панель</span></header>` }));
}
endpointPicker();

/* ---------- проверка подключения (пробная запись) ---------- */
function probeConfirm() {
  resetPage();
  const body = `<div class="fsec" style="border-top:0">
<div class="card2" data-dc-id="probe-path"><h3>${I("file", "sm")}Что будет записано</h3><dl class="certgrid" style="grid-template-columns:130px 1fr"><dt>Путь пробы</dt><dd class="mono">site-assets / .commander-probe / 7c1e4a90-probe.tmp</dd><dt>Размер</dt><dd>1 КБ, случайное содержимое</dd><dt>Шаги</dt><dd>создать → прочитать и сверить → заменить → удалить; по ходу определяются возможности</dd></dl></div>
${callout("warn", "triangle-alert", "Бакет с версионированием оставит следы", "Если в бакете включены версии, удаление пробного файла оставит старую версию и маркер удаления — они займут место, пока их не уберёт правило жизненного цикла. Commander не может их стереть сам.")}
${callout("info", "lock", "Секрет и TLS уже проверены", "Отпечаток сверен до отправки секрета. Пробная запись идёт только внутри пути пробы; другие объекты не трогаются.")}</div>`;
  const footer = `<span class="grow hint">Результат и дату проверки сохраним в профиле.</span><button class="btn lg">Отмена<span class="kbd">Esc</span></button><button class="btn lg primary">Проверить и записать пробу<span class="kbd">↵</span></button>`;
  const html = dlg({ id: "probe-confirm", w: 700, icon: "refresh-cw", title: "Проверить подключение assets-prod?", lead: "Проверка делает пробную запись на сервере — иначе возможности не доказать.", body, footer });
  const list = `<div class="conn"><section class="listcol">${toolbar(false)}<div class="list">${rows(false, "assets-prod")}</div>${footBar()}</section>${inspector(P["assets-prod"])}</div>`;
  emit("probe-confirm.html", shell({ title: "Проверка подключения — Commander", body: list + html }));
}
probeConfirm();

function probeResult(w7 = false) {
  resetPage();
  const step = (ok, t, d) => `<div class="secbox">${I(ok === "ok" ? "circle-check" : ok === "warn" ? "triangle-alert" : "x-circle", ok === "ok" ? "tone-good" : "tone-warn")}<div class="t"><b style="font-weight:500">${t}</b><span class="sub2">${d}</span></div></div>`;
  const body = `<div class="fsec" style="border-top:0">${callout("warn", "triangle-alert", "Проверка прошла с оговоркой", "Создавать новые файлы нельзя: проба не подтвердила атомарное «создать, если нет», а окно проверки владелец не разрешал. Чтение и замена по ETag работают.")}
<div class="card2" data-dc-id="probe-steps"><h3>Пробная запись · dav.example.test · /files/alex/docs/.commander-probe/</h3>${step("ok", "Файл создан и прочитан", "1 КБ, содержимое совпало")}${step("ok", "Файл заменён по ETag", "версия цели доказана")}${step("ok", "Пробный файл удалён", "в корне пробы ничего не осталось")}${step("warn", "Создание «только если нет» — не подтверждено", "запись отказана; разрешить окно проверки можно в профиле — флажок «Создание файлов»")}</div>
<div class="kv"><span>Возможности</span><b>9 из 14 · условно: atomicReplace, seek</b></div><div class="kv"><span>Дата проверки</span><b>28.11.2026 09:05 · записано в профиль</b></div></div>`;
  const footer = `<span class="grow hint">${w7 ? "" : "Профиль не изменён — менялась только дата проверки."}</span><button class="btn lg">Матрица возможностей</button><button class="btn lg">Открыть профиль</button><button class="btn lg primary">Закрыть<span class="kbd">Esc</span></button>`;
  const html = dlg({ id: "probe-result", w: w7 ? 700 : 720, icon: "circle-check", tone: "warn", title: "Проверка завершена · docs-webdav", lead: "28.11.2026 09:05 · пробная запись удалена", body, footer });
  const list = `<div class="conn" style="grid-template-columns:${w7 ? "1fr" : "1fr 400px"}"><section class="listcol">${toolbar(w7)}<div class="list">${rows(w7, "docs-webdav")}</div>${footBar()}</section>${w7 ? "" : inspector(P["docs-webdav"])}</div>`;
  emit(w7 ? "probe-result-768.html" : "probe-result.html", shell({ title: "Итог проверки — Commander", body: list + html, w: w7 ? 768 : 1440, w7 }));
}
probeResult();
probeResult(true);

/* ---------- design.json ---------- */
const ab = (id, title, file, w, group) => ({ id, title, file, width: w, height: 1024, group });
const manifest = {
  version: 1,
  title: "Commander — этап 2b",
  kind: "prototype",
  description: "Экраны этапа 2b в направлении v2: список профилей подключений, формы S3/WebDAV/SMB/FTP, ввод секрета, закрепление TLS-отпечатка и отказ при смене сертификата, смена адресата профиля, матрица возможностей, отказы tls_rejected и capability_*. Состояния: пусто, заполнено, ошибка, загрузка; клавиатура; 1440 и 768.",
  artboards: [
    ab("profiles", "Список профилей", "profiles.html", 1440, "stage-2b"),
    ab("profiles-states", "Список: пусто, загрузка, ошибки", "profiles-states.html", 1440, "stage-2b"),
    ab("form-s3", "Форма S3", "form-s3.html", 1440, "stage-2b"),
    ab("form-webdav", "Форма WebDAV", "form-webdav.html", 1440, "stage-2b"),
    ab("form-smb", "Форма SMB", "form-smb.html", 1440, "stage-2b"),
    ab("form-ftp", "Форма FTP: без шифрования", "form-ftp.html", 1440, "stage-2b"),
    ab("secret-input", "Ввод секрета", "secret-input.html", 1440, "stage-2b"),
    ab("tls-pin-first", "TLS: первое подключение", "tls-pin-first.html", 1440, "stage-2b"),
    ab("tls-pin-changed", "TLS: сертификат изменился", "tls-pin-changed.html", 1440, "stage-2b"),
    ab("retarget", "Смена адресата профиля", "retarget.html", 1440, "stage-2b"),
    ab("capabilities", "Матрица возможностей", "capabilities.html", 1440, "stage-2b"),
    ab("refusal-tls", "Отказ tls_rejected", "refusal-tls.html", 1440, "stage-2b"),
    ab("refusal-capability", "Отказ capability_rename", "refusal-capability.html", 1440, "stage-2b"),
    ab("endpoint-picker", "Выбор endpoint: добавить подключение", "endpoint-picker.html", 1440, "stage-2b"),
    ab("probe-confirm", "Проверка: что запишем", "probe-confirm.html", 1440, "stage-2b"),
    ab("probe-result", "Проверка: итог", "probe-result.html", 1440, "stage-2b"),
    ab("probe-result-768", "Проверка: итог · 768", "probe-result-768.html", 768, "stage-2b-768"),
    ab("keyboard", "Клавиатура и фокус", "keyboard.html", 1440, "stage-2b"),
    ab("profiles-768", "Список профилей · 768", "profiles-768.html", 768, "stage-2b-768"),
    ab("profiles-768-detail", "Подключение (панель) · 768", "profiles-768-detail.html", 768, "stage-2b-768"),
    ab("form-ftp-768", "Форма FTP · 768", "form-ftp-768.html", 768, "stage-2b-768"),
    ab("tls-pin-first-768", "TLS: первое подключение · 768", "tls-pin-first-768.html", 768, "stage-2b-768"),
    ab("tls-pin-changed-768", "TLS: сертификат изменился · 768", "tls-pin-changed-768.html", 768, "stage-2b-768"),
    ab("retarget-768", "Смена адресата · 768", "retarget-768.html", 768, "stage-2b-768"),
    ab("capabilities-768", "Матрица возможностей · 768", "capabilities-768.html", 768, "stage-2b-768"),
  ],
  tweaks: [
    { id: "rowh", label: "Высота строки", type: "range", var: "--row-h", min: 22, max: 36, step: 2, unit: "px", default: 28 },
    { id: "fs", label: "Размер шрифта", type: "range", var: "--font-size", min: 12, max: 15, step: 1, unit: "px", default: 13 },
    { id: "sel", label: "Цвет выделения", type: "color", var: "--sel", default: "#e5a15a" },
  ],
};
writeFileSync(join(out, "design.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("ok", manifest.artboards.length, "artboards");
