import { readFileSync, writeFileSync } from "node:fs";
import { I, callout, kv, resetPage, shell, tag } from "../../stage-2b/src/lib.mjs";
import { packages, states, sources, refusals, failures } from "./fixtures.mjs";

const style = readFileSync(new URL("style.css", import.meta.url), "utf8");
const prototype = readFileSync(new URL("prototype.js", import.meta.url), "utf8");
let narrow;
const save = (file, content) => writeFileSync(new URL(`../${file}`, import.meta.url), content);
const suffix = () => narrow ? "-768" : "";
const link = (id, board, title, cls = "") => `<a class="btn ${cls}" data-dc-id="${id}" href="${board}${suffix()}.html">${title}</a>`;
const button = (id, title, attrs = "", cls = "") => `<button type="button" class="btn ${cls}" data-dc-id="${id}" ${attrs}>${title}</button>`;
const status = (key) => tag(states[key][1], states[key][0]);
const section = (id, title, body) => `<section class="isec" data-dc-id="${id}"><h3>${title}</h3>${body}</section>`;
const note = (tone, title, body) => callout(tone, {good:"circle-check", bad:"x-circle", warn:"triangle-alert", info:"list-checks"}[tone], title, body);
const footer = (body) => `<footer class="foot" data-dc-id="statusbar">${body}</footer>`;
const field = (id, label, value, hint = "") => `<label class="fld" data-dc-id="${id}"><span class="lbl">${label}</span><input class="inp mono" name="${id}" value="${value}" required>${hint ? `<span class="hint">${hint}</span>` : ""}</label>`;
const header = (view) => `<header class="pagehead" data-dc-id="pagehead"><h1>Commander</h1><span class="sep">/</span>${view
  ? "<strong>Просмотр</strong>"
  : `<nav aria-label="Страницы Commander"><a class="btn" data-dc-id="connections" href="../stage-2b/profiles${suffix()}.html">Подключения</a><a class="btn" data-dc-id="extensions" href="manager${suffix()}.html" aria-current="page">Расширения</a></nav>`}
  <span class="grow"></span>${view ? "" : `<span class="owner sub2">${I("lock","sm")} Управляет владелец</span>`}</header>`;

function dialog(id, title, lead, body, actions, auto = true) {
  return `<dialog class="dlg" aria-labelledby="${id}-title" data-dc-id="${id}" id="${id}" ${auto ? "data-auto" : ""}>
    <header>${I(id === "modified" ? "shield-alert" : "folder")}<h2 id="${id}-title">${title}</h2></header>
    <p class="lead">${lead}</p><div class="body">${body}</div><footer>${actions}</footer></dialog>`;
}

const log = `<ul class="log mono" data-dc-id="log-entries">
  <li><time>18:42:16</time><span class="tone-good">Старт</span> · версия 1.4.0</li>
  <li><time>18:41:55</time><span class="tone-info">Перезапуск</span> · после паузы</li>
  <li><time>18:41:53</time><span class="tone-bad">Ошибка</span> · extension_failed / crashed</li>
  <li><time>18:41:53</time><span class="muted">stderr</span> · viewer: unexpected end of input</li>
</ul>`;

function inspector(pkg, idx, selected, tab) {
  const state = pkg.status;
  const incompatible = state === "incompatible";
  const installing = state === "installing";
  const enable = {enabled:"Отключить",disabled:"Включить",crashed:"Включить снова"}[state];
  const details = section(`origin-${idx}`, "Пакет", kv([["Источник",pkg.location],["Версия",`<span data-current-version>${pkg.version}</span>`],["API расширения",pkg.api],["API Commander","1.0"]]) +
    (incompatible ? note("warn","Требуется API 2.x","Commander поддерживает API 1.0. Установите совместимую версию расширения.") : tag("good","Совместимо","check"))) +
    section(`permissions-${idx}`, "Объявленные права", `<p>${pkg.rights}</p>` + note("warn","Доверенное: Commander не ограничивает его код","Перечень прав объявлен пакетом. Код выполняется на сервере Commander с доступом процесса к файлам, сети и процессам хоста.")) +
    section(`contribution-${idx}`,"Вклад",`<p>${pkg.contribution}</p>`) +
    (state === "modified" ? section(`mismatch-${idx}`, "Целостность", note("warn","SHA-256 не совпал","Запуск приостановлен до явного подтверждения владельца.")) : "");
  const actions = (enable ? button(`toggle-${idx}`,enable,`data-action="toggle" data-index="${idx}"`) : "") +
    (state === "modified" ? link("review-modified","modified","Проверить изменения","primary") : "") +
    (!installing ? button(`update-${idx}`,"Обновить…",'data-dialog="update"') + button(`rollback-${idx}`,"Откатить…",pkg.previous ? 'data-dialog="rollback"' : 'disabled title="Предыдущая версия отсутствует"') + button(`delete-${idx}`,"Удалить…",'data-dialog="remove"',"danger") : "");
  return `<aside class="insp" data-dc-id="inspector-${idx}" data-inspector="${idx}" data-version="${pkg.version}" data-previous="${pkg.previous ?? ""}" ${idx === selected ? "" : "hidden"}>
    <div class="ih">${button(`back-${idx}`,"← К списку",'data-back',"narrow-only")}<h2 tabindex="-1">${pkg.name} <span data-package-state>${status(state)}</span></h2>
    <div class="mono muted">${pkg.id}</div></div>
    <nav class="tabs" aria-label="Разделы карточки">
      ${button(`details-${idx}`,"Сведения",`data-tab="details" aria-pressed="${tab !== "log"}"`,tab === "log" ? "" : "on")}
      ${button(`log-${idx}`,"Журнал",`data-tab="log" aria-pressed="${tab === "log"}"`,tab === "log" ? "on" : "")}
    </nav>
    <div class="scroll" data-tabpanel="details" ${tab === "log" ? "hidden" : ""}>${details}</div>
    <div class="scroll" data-tabpanel="log" ${tab !== "log" ? "hidden" : ""}>${section(`events-${idx}`,"События процесса",idx === 0 ? log : '<p class="muted">Событий процесса пока нет.</p>')}</div>
    <div class="iacts" data-dc-id="actions-${idx}">${actions}</div></aside>`;
}

function manager({ selected = 0, detail = false, tab = "details", state = "filled", items = packages } = {}) {
  const rows = items.map((pkg, idx) => `<tr class="${idx === selected ? "cur" : ""}" data-dc-id="package-${idx}"><td>
    <button class="namebutton" data-select="${idx}" aria-current="${idx === selected}"><strong>${pkg.name}</strong><span class="sub2 mono">${pkg.id}</span></button>
    </td><td class="mono">${pkg.version}</td><td>${pkg.source}</td><td data-row-state>${status(pkg.status)}</td></tr>`).join("");
  const list = {
    filled: `<div class="list"><table aria-label="Установленные расширения"><thead><tr><th class="names">Расширение</th><th class="version">Версия</th><th class="source">Источник</th><th class="status">Состояние</th></tr></thead><tbody>${rows}</tbody></table></div>`,
    loading: `<div class="state-list" aria-busy="true"><div class="bar" role="status"><span class="spin"></span>Загружаем расширения…</div><div class="sk"></div><div class="sk"></div><div class="sk"></div></div>`,
    empty: `<div class="empty">${I("folder")}<h2>Расширений пока нет</h2><p class="muted">Установите просмотрщик или провайдер с сервера Commander либо из Git.</p>${link("empty-install","install-directory","Установить расширение…","primary")}</div>`,
    error: `<div class="empty" role="alert">${I("x-circle","tone-bad")}<h2>Список расширений недоступен</h2><p class="muted">Сервер Commander не ответил.</p>${link("retry-list","manager-loading","Повторить")}</div>`
  }[state];
  return `<div class="conn manager" data-dc-id="manager" data-panel="${detail ? "detail" : "list"}" ${state !== "filled" ? 'style="grid-template-columns:1fr"' : ""}>
    <section class="listcol" aria-label="Список расширений"><div class="bar"><strong>Установленные расширения</strong><span class="grow"></span>
    ${state === "loading" ? button("start-install","Установить…","disabled","primary") : link("start-install","install-directory","Установить…","primary")}</div>
    ${list}${footer(state === "filled" ? `Установлено · ${items.length}` : "Расширения Commander")}</section>
    ${state === "filled" ? items.map((pkg, idx) => inspector(pkg, idx, selected, idx === selected ? tab : "details")).join("") : ""}</div>`;
}

function managementDialogs() {
  const actions = (id, title, cls = "primary") => `<span class="grow"></span>${button(`cancel-${id}`,"Отмена","data-close")}${button(`confirm-${id}`,title,`data-commit="${id}"`,cls)}`;
  return [
    dialog("update","Обновить расширение","Новая версия будет установлена рядом с текущей. Открытые просмотры и задания завершатся на прежней версии.",
      '<div class="fsec"><p>Укажите собранный пакет новой версии с тем же id. После установки текущая версия будет доступна для отката.</p></div>',
      `<span class="grow"></span>${button("cancel-update","Отмена","data-close")}${link("select-update-source","install-update-git","Выбрать источник…","primary")}`,false),
    dialog("rollback","Откатить расширение","Новые просмотры и задания будут использовать предыдущую версию.",
      '<div class="fsec"><p class="mono" data-rollback-versions></p></div>',actions("rollback","Откатить"),false),
    dialog("remove","Удалить расширение","Оно исчезнет из списка доступных расширений.",
      '<div class="fsec"><p data-package-name></p></div>',actions("remove","Удалить","danger"),false)
  ].join("");
}

function install(source, step = "input", update = false) {
  const [, label, demoValue] = sources[source];
  const value = update ? demoValue.replace("elf-summary","binary-viewer") : demoValue;
  const tabs = `<nav class="tabs" aria-label="Источник пакета">${Object.entries(sources).map(([id,[title]]) =>
    id === source ? `<span class="btn on" aria-current="true">${title}</span>` : link(`source-${id}`,`install-${id}`,title)).join("")}</nav>`;
  const input = `<form id="source-form" class="fsec" data-demo-form data-source="${source}" data-update="${update}">${field("source-path",label,value,source === "archive" ? "Поддерживаются .tgz и .zip." : "")}
    ${source === "git" ? field("ref","Ref",update ? "v1.5.0" : "v1.0.2","Тег, ветка или идентификатор коммита.") : ""}</form>`;
  const review = `<div class="fsec" data-dc-id="install-review">${note("good","Проверки пройдены","Пакет готов к установке.")}
    <dl class="facts"><dt>Пакет</dt><dd>${update ? "Разбор бинарников" : "Сводка ELF"} · <code>${update ? "local.binary-viewer" : "local.elf-summary"}</code></dd><dt>Версия</dt><dd>${update ? "1.5.0" : "1.0.2"}</dd><dt>Совместимость</dt><dd>API 1.x · darwin-arm64</dd><dt>Вклад</dt><dd>Просмотрщик ELF, Mach-O, PE</dd><dt>Заявленные права</dt><dd>Чтение через host.read</dd></dl>
    ${note("warn","Доверенное: Commander не ограничивает его код","Устанавливайте только пакет, которому доверяете. SHA-256 позволит сравнить его файлы при следующем запуске.")}</div>`;
  const reject = `<div class="fsec">${note("bad","Пакет отклонён","В этом примере элемент ../viewer выходит за пределы пакета. Расширение не установлено.")}
    <details data-dc-id="refusal-examples"><summary>Другие причины отказа</summary><table class="errors"><thead><tr><th>Проверка</th><th>Сообщение</th></tr></thead><tbody>
    ${refusals.map(([a,b],i) => `<tr data-dc-id="refusal-${i}"><td>${a}</td><td>${b}</td></tr>`).join("")}</tbody></table></details></div>`;
  const steps = {
    input: [(update ? "" : tabs) + input, `<span class="grow"></span>${button("cancel","Отмена","data-close")}<button class="btn primary" form="source-form" data-dc-id="validate">Проверить пакет</button>`],
    rejected: [reject,`<span class="grow"></span>${link("edit-source","install-archive","Изменить источник","primary")}`],
    ready: [review,`<span class="grow"></span>${button("cancel","Отмена","data-close")}${link("confirm-install",update ? "install-updated" : "install-success",update ? "Установить обновление" : "Установить","primary")}`],
    success: [`<div class="fsec" role="status">${note("good",update ? "Обновление установлено" : "Пакет установлен",update ? "Версия 1.5.0 готова к новым просмотрам. Версия 1.4.0 доступна для отката." : "Контрольные суммы SHA-256 записаны. Включить расширение можно в его карточке.")}</div>`,
      `<span class="grow"></span>${button("finish","Готово","data-close","primary")}`]
  };
  return dialog(step === "success" ? "install-finished" : "install",update ? "Обновление расширения" : "Установка расширения",
    step === "input" ? "Укажите источник собранного пакета. Commander проверит его перед установкой." : "Собранный пакет расширения Commander",
    ...steps[step]);
}

function modified() {
  return dialog("modified","Файлы пакета изменились","Разбор объектов · local.object-viewer · 1.0.0",
    `<div class="fsec">${note("warn","SHA-256 не совпал","Запуск приостановлен. Проверьте изменённый файл перед повторным доверием пакету.")}
      <dl class="facts hashes" data-dc-id="hash-diff"><dt>Файл</dt><dd><code>bin/viewer</code></dd><dt>При установке</dt><dd><code>3fa9c1075eb288d4196cf02a73e50b9d44a18e36c75f12b9d0683af4912c7e05</code></dd>
      <dt>Сейчас</dt><dd><code>3fa9c1075eb288d4196cf02a73e50b9d8b17d24ec75f12b9d0683af46a907e05</code></dd></dl>
      <p>Совпадение SHA-256 подтверждает тот же пакет, который установили, а не автора.</p>
      <label class="check" data-dc-id="owner-confirm"><input type="checkbox" data-confirm-modified>Я проверил изменения и доверяю текущим файлам пакета.</label></div>`,
    `<span class="grow"></span>${button("cancel-modified","Отмена","data-close")}${button("trust-modified","Подтвердить изменения","disabled data-commit=\"modified\"","primary")}`);
}

function chooser(auto = true, text = false) {
  return dialog("chooser","Открыть с помощью",text ? "format.ts" : "sample.elf · 12 КиБ",
    `<div class="fsec page-picker" data-dc-id="viewer-choices">${[
      ...(text ? [["Просмотр исходников","local.source-viewer · приоритет 100","text"]] : [
        ["Разбор бинарников","local.binary-viewer · приоритет 100","binary"],
        ["Сводка ELF","local.elf-summary · приоритет 80","summary"]
      ]),
      ["Встроенный просмотр","Текст, hex и изображения",text ? "builtin-text" : "builtin"]
    ].map(([name,sub,target],i) =>
      `<button class="choice" type="button" data-dc-id="viewer-choice-${i}" data-viewer="${target}" aria-pressed="${i === 0}">${I(i === 2 ? "eye" : "list-checks")}<span><strong>${name}</strong><span class="sub2">${sub}</span></span></button>`).join("")}</div>`,
    `<span class="grow"></span>${button("cancel-viewer","Отмена","data-close")}${button("open-viewer","Открыть","data-open-viewer","primary")}`,auto);
}

function block(id, title, body) {
  return `<section class="block" data-dc-id="${id}"><h3>${title}</h3>${body}</section>`;
}

function binary(builtin = false) {
  const bytes = ["7F 45 4C 46 02 01 01 00","00 00 00 00 00 00 00 00","03 00 3E 00 01 00 00 00","40 10 00 00 00 00 00 00"];
  const hex = block("hex","Байты файла",`<div class="mono" aria-label="Байты и смещения">${bytes.map((line,i) =>
    `<div class="hexline"><span>0x${(i*8).toString(16).toUpperCase().padStart(4,"0")}</span><span>${line.split(" ").map((byte,j) => `<span data-byte="${i*8+j}" style="color:inherit">${!builtin && i === 0 && j < 4 ? `<mark>${byte}</mark>` : byte}</span>`).join(" ")}</span></div>`).join("")}</div>
    <p class="byte-caption mono" data-dc-id="byte-range" data-range aria-live="polite">${builtin ? "0x0000–0x001F" : "Сигнатура · 0x0000–0x0003 · 4 байта"}</p>`);
  if (builtin) return `<div class="doc">${hex}</div>`;
  const tree = block("tree","Заголовок ELF",`<div class="tree" data-range-tree aria-label="Поля заголовка ELF"><details open><summary data-dc-id="tree-root">Заголовок файла</summary>
    ${[["Сигнатура",0,3],["Класс",4,4],["Порядок байтов",5,5],["Архитектура",18,19],["Точка входа",24,31]].map(([name,start,end],i) =>
      `<button type="button" data-dc-id="tree-node-${i}" data-start="${start}" data-end="${end}" aria-pressed="${i === 0}">${name}</button>`).join("")}</details></div>`);
  const rows = [[".text","0x1040","2048","RX"],[".rodata","0x1840","512","R"],[".data","0x2040","256","RW"]];
  return `<div class="doc"><div class="binary">${tree}${hex}</div>
    ${block("fields","Сведения о файле",'<dl class="facts"><dt>Формат</dt><dd>ELF64</dd><dt>Архитектура</dt><dd>x86-64</dd><dt>Точка входа</dt><dd class="mono">0x1040</dd></dl>')}
    ${block("table","Секции",`<table aria-label="Секции ELF"><thead><tr><th>Имя</th><th>Смещение</th><th>Размер, Б</th><th>Флаги</th></tr></thead><tbody>${rows.map((row,i) => `<tr data-dc-id="section-${i}">${row.map(cell => `<td class="mono">${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>`)}
    ${block("message","Символы",'<p class="message muted">Таблица символов отсутствует в файле.</p>')}</div>`;
}

function codeWindow() {
  const windows = [
    ['<span class="kw">export const</span> title = <span class="str">"Commander"</span>', '', '<span class="kw">export function</span> sizeLabel(bytes: number) {', '  <span class="kw">return</span> bytes.toLocaleString(<span class="str">"ru-RU"</span>) + <span class="str">" Б"</span>', '}', '', '<span class="muted">// Тестовое значение передаётся в UI как текст</span>', '<span class="kw">const</span> example = <span class="str">"&lt;script&gt;"</span>'],
    ['<span class="kw">export function</span> readWindow(offset: number) {', '  <span class="kw">return</span> { offset, count: 128 }', '}', '', '<span class="kw">const</span> first = readWindow(0)', '<span class="kw">const</span> next = readWindow(128)', '', '<span class="kw">export</span> { first, next }']
  ];
  return `<div class="doc">${block("text","TypeScript", windows.map((lines,i) =>
    `<div class="code mono" data-window="${i}" ${i ? "hidden" : ""}>${lines.map((line,j) => `<div><span class="line-no" aria-hidden="true">${i * 8 + j + 1}</span><code>${line}</code></div>`).join("")}</div>`).join("") +
    '<p class="message muted" data-window="loading" role="status" hidden><span class="spin"></span> Загружаем окно документа…</p>')}</div>`;
}

function view(kind) {
  const text = kind === "text";
  let body;
  if (text) body = codeWindow();
  else if (kind === "empty") body = `<div class="empty"><h2>Документ пуст</h2><p class="muted">Просмотрщик вернул документ без блоков.</p></div>`;
  else if (kind === "summary") body = `<div class="doc">${block("summary","Сводка ELF",'<dl class="facts"><dt>Формат</dt><dd>ELF64</dd><dt>Архитектура</dt><dd>x86-64</dd></dl>')}</div>`;
  else if (kind === "loading") body = `<div class="empty" role="status"><span class="spin"></span><h2>Открываем документ…</h2><p class="muted">Запрашиваем первое окно у просмотрщика.</p></div>`;
  else if (kind === "error") {
    body = `<div class="doc">${Object.entries(failures).map(([id,[title,description]],i) =>
      `<section class="block" data-dc-id="failure-${id}" data-failure="${id}" ${i ? "hidden" : ""}><h3 class="mono">extension_failed / ${id}</h3>
      <div class="isec" role="alert"><h2>${title}</h2><p>${description}</p><div class="actions">${link("fallback-"+id,"viewer-builtin","Встроенный просмотр","primary")}
      ${id === "timeout" ? link("retry-viewer","viewer-loading","Повторить") : ""}</div></div></section>`).join("")}
      <details data-dc-id="failure-examples"><summary class="muted">Причины ошибки в макете</summary><div class="actions">${Object.keys(failures).map(id =>
        button("reason-"+id,id,`data-reason="${id}" aria-pressed="${id === "timeout"}"`)).join("")}</div></details></div>`;
  } else body = binary(kind === "builtin");

  const name = text ? "format.ts" : "sample.elf";
  const active = text ? "Просмотр исходников · 1.2.1" : kind === "builtin" ? "Встроенный просмотр · Hex" : kind === "summary" ? "Сводка ELF · 1.0.2" : "Разбор бинарников · 1.4.0";
  const range = text
    ? `<span class="window-status" data-window-status role="status">Строки 1–8 из 1 000 000</span><span class="grow"></span>
        ${button("previous-window","Назад",'data-window-step="-1" disabled')}${button("next-window","Дальше",'data-window-step="1"')}`
    : `<span>${kind === "loading" ? "Ожидание просмотрщика" : kind === "error" ? "Просмотр прерван" : "12 КиБ · режим чтения"}</span>`;
  return `<section class="viewer" aria-label="Окно просмотра Commander" data-dc-id="viewer">
    <div class="bar"><div class="grow"><h2>${name}</h2><p class="sub2" data-viewer-label>${active}</p></div>
      ${button("open-with","Открыть с помощью…",'data-dialog="chooser"')}</div>
    <div class="scroll" tabindex="0" aria-label="Документ">${body}</div>${footer(range)}</section>`;
}

const installed = {
  ...packages[0], name:"Сводка ELF", id:"local.elf-summary", version:"1.0.2", source:"Архив .tgz",
  location:"/srv/commander-packages/elf-summary.tgz", status:"disabled", previous:null,
  contribution:"Просмотрщик · ELF · приоритет 80"
};
const updated = [{...packages[0], version:"1.5.0", source:"Git · v1.5.0",
  location:packages[0].location.replace("v1.4.0","v1.5.0"), previous:"1.4.0"}, ...packages.slice(1)];

const boards = [
  ["manager","Расширения · список","manager",() => manager()+managementDialogs()],
  ["manager-detail","Карточка · несовместимо","manager",() => manager({selected:3, detail:true})+managementDialogs()],
  ["manager-log","Карточка · журнал","manager",() => manager({detail:true,tab:"log"})+managementDialogs()],
  ["manager-empty","Расширения · пусто","states",() => manager({state:"empty"})],
  ["manager-loading","Расширения · загрузка","states",() => manager({state:"loading"})],
  ["manager-error","Расширения · ошибка","states",() => manager({state:"error"})],
  ...Object.entries(sources).map(([source,[label]]) => [`install-${source}`,`Установка · ${label}`,"installation",() => manager()+install(source)]),
  ["install-rejected","Установка · отказ","installation",() => manager()+install("archive","rejected")],
  ["install-ready","Установка · проверено","installation",() => manager()+install("archive","ready")],
  ["install-success","Установка · успех","installation",() => manager({items:[...packages,installed],selected:packages.length,detail:true})+install("archive","success")+managementDialogs()],
  ["install-update-git","Обновление · пример из Git","installation",() => manager()+install("git","input",true)],
  ["install-update-ready","Обновление · проверено","installation",() => manager()+install("git","ready",true)],
  ["install-updated","Обновление · успех","installation",() => manager({items:updated,detail:true})+install("git","success",true)+managementDialogs()],
  ["modified","Изменённый пакет · подтверждение","manager",() => manager({selected:5,detail:true})+modified()],
  ["open-with","Просмотр · выбор просмотрщика","viewer",() => view("binary")+chooser()],
  ["viewer-binary","Просмотр · дерево, hex, поля и таблица","viewer",() => view("binary")+chooser(false)],
  ["viewer-text","Просмотр · текст и окна","viewer",() => view("text")+chooser(false,true)],
  ["viewer-summary","Просмотр · сводка ELF","viewer",() => view("summary")+chooser(false)],
  ["viewer-empty","Просмотр · пустой документ","viewer",() => view("empty")+chooser(false)],
  ["viewer-loading","Просмотр · загрузка","viewer",() => view("loading")+chooser(false)],
  ["viewer-error","Просмотр · extension_failed","viewer",() => view("error")+chooser(false)],
  ["viewer-builtin","Просмотр · встроенный hex","viewer",() => view("builtin")+chooser(false)]
];

const artboards = [];
for (const [id,title,group,render] of boards) {
  for (const width of [1440,768]) {
    narrow = width === 768;
    resetPage();
    const height = narrow ? 900 : 1024;
    const boardId = id + suffix();
    const file = boardId + ".html";
    const html = shell({title,body:render(),head:header(group === "viewer"),w:width,w7:narrow,extraCss:style});
    save(file,html.replace("</body>",`<script>${prototype}</script></body>\n`));
    artboards.push({id:boardId,title:`${title} · ${width}`,file,width,height,group:id});
  }
}
save("design.json",JSON.stringify({version:1,title:"Commander — этап 3 · S41",kind:"prototype",
  description:"Расширения и просмотрщики Commander в направлении v2 и токенах 2b, на 1440 и 768.",artboards},null,2)+"\n");
