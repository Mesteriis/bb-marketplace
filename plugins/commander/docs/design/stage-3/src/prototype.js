// Переходы макета работают на демонстрационных данных.
const manager = document.querySelector(".manager");
const narrow = () => matchMedia("(max-width:900px)").matches;
const suffix = () => document.body.classList.contains("w7") ? "-768" : "";
function go(board) {
  const link = document.createElement("a");
  link.href = board + suffix() + ".html";
  document.body.append(link);
  link.click();
  link.remove();
}

function selectPackage(index, focus = true) {
  for (const detail of document.querySelectorAll("[data-inspector]")) {
    detail.hidden = detail.dataset.inspector !== index;
  }
  for (const row of document.querySelectorAll("[data-select]")) {
    const selected = row.dataset.select === index;
    row.setAttribute("aria-current", selected);
    row.closest("tr").classList.toggle("cur", selected);
  }
  manager.dataset.panel = "detail";
  if (focus && narrow()) document.querySelector("[data-inspector]:not([hidden]) h2").focus();
}

function backToList() {
  manager.dataset.panel = "list";
  document.querySelector('[data-select][aria-current="true"]')?.focus();
}

function setPackageState(detail, state) {
  const label = state === "enabled" ? "Включено" : "Отключено";
  const row = document.querySelector(`[data-select="${detail.dataset.inspector}"]`).closest("tr");
  for (const target of [row.querySelector("[data-row-state] .tag"),detail.querySelector("[data-package-state] .tag")]) {
    target.className = state === "enabled" ? "tag good" : "tag";
    target.textContent = label;
  }
}

let activeDialog;
let dialogInvoker;
function openDialog(dialog, invoker) {
  activeDialog = dialog;
  dialogInvoker = invoker;
  dialog.showModal();
  const first = dialog.querySelector("input:not([type=checkbox])") ?? dialog.querySelector("[data-close],button,a");
  first?.focus();
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("close", () => {
    activeDialog = null;
    const invoker = dialogInvoker;
    dialogInvoker = null;
    if (invoker?.isConnected) invoker.focus();
    else if (dialog.hasAttribute("data-auto")) {
      if (dialog.id === "chooser") go("viewer-binary");
      else if (dialog.id === "install-finished") document.querySelector(".insp:not([hidden]) h2")?.focus();
      else if (dialog.id === "modified") {
        document.querySelector("[data-dc-id=review-modified]")?.focus();
      } else go("manager");
    }
  });
}
const initialDialog = document.querySelector("[data-auto]");
if (initialDialog) openDialog(initialDialog);

function selectRange(control) {
  const start = Number(control.dataset.start);
  const end = Number(control.dataset.end);
  for (const node of document.querySelectorAll("[data-start]")) node.setAttribute("aria-pressed", node === control);
  for (const cell of document.querySelectorAll("[data-byte]")) {
    const index = Number(cell.dataset.byte);
    const highlighted = index >= start && index <= end;
    if (highlighted && !cell.firstElementChild) {
      const mark = document.createElement("mark");
      mark.textContent = cell.textContent;
      cell.replaceChildren(mark);
    } else if (!highlighted && cell.firstElementChild) {
      cell.textContent = cell.textContent;
    }
  }
  const offset = (number) => "0x" + number.toString(16).toUpperCase().padStart(4, "0");
  const length = end - start + 1;
  document.querySelector("[data-range]").textContent =
    `${control.textContent} · ${offset(start)}–${offset(end)} · ${length} ${length === 1 ? "байт" : "байта"}`;
}

let currentWindow = 0;
let openingWindow = false;
function switchWindow(direction) {
  if (openingWindow) return;
  openingWindow = true;
  const nextWindow = currentWindow + direction;
  const status = document.querySelector("[data-window-status]");
  const panes = Array.from(document.querySelectorAll("[data-window]"));
  panes.forEach((pane) => { pane.hidden = pane.dataset.window !== "loading"; });
  status.textContent = "Загрузка окна…";
  setTimeout(() => {
    panes.forEach((pane) => { pane.hidden = pane.dataset.window !== String(nextWindow); });
    status.textContent = nextWindow ? "Строки 9–16 из 1 000 000" : "Строки 1–8 из 1 000 000";
    const prev = document.querySelector('[data-window-step="-1"]');
    const next = document.querySelector('[data-window-step="1"]');
    const focused = document.activeElement;
    prev.disabled = nextWindow === 0;
    next.disabled = nextWindow === 1;
    if (focused === next && next.disabled) prev.focus();
    if (focused === prev && prev.disabled) next.focus();
    currentWindow = nextWindow;
    openingWindow = false;
  }, 220);
}

document.addEventListener("change", (event) => {
  if (event.target.matches("[data-confirm-modified]")) {
    document.querySelector('[data-commit="modified"]').disabled = !event.target.checked;
  }
});
document.addEventListener("submit", (event) => {
  if (!event.target.matches("[data-demo-form]")) return;
  event.preventDefault();
  const path = new FormData(event.target).get("source-path");
  const update = event.target.dataset.update === "true";
  const waiting = activeDialog.querySelector(".body");
  waiting.textContent = "Проверяем manifest, состав пакета и платформу…";
  waiting.setAttribute("role", "status");
  waiting.style.padding = "12px 20px";
  document.querySelector('button[form="source-form"]').disabled = true;
  setTimeout(() => {
    if (activeDialog) go(path.split("/").includes("..") ? "install-rejected" : update ? "install-update-ready" : "install-ready");
  }, 350);
});

document.addEventListener("click", ({target}) => {
  const control = target.closest("button");
  if (!control) return;
  const data = control.dataset;
  const panel = control.closest("[data-inspector]");
  if (data.select !== undefined) selectPackage(data.select);
  if (data.back !== undefined) backToList();
  if (data.tab) {
    for (const tab of panel.querySelectorAll("[data-tab]")) {
      tab.setAttribute("aria-pressed", tab === control);
      tab.classList.toggle("on", tab === control);
    }
    for (const region of panel.querySelectorAll("[data-tabpanel]")) region.hidden = region.dataset.tabpanel !== data.tab;
  }
  if (data.action === "toggle") {
    const state = control.textContent === "Отключить" ? "disabled" : "enabled";
    setPackageState(panel,state);
    control.textContent = state === "enabled" ? "Отключить" : "Включить";
  }
  if (data.dialog) {
    const dialog = document.getElementById(data.dialog);
    const pkgName = dialog.querySelector("[data-package-name]");
    if (pkgName) pkgName.textContent = panel.querySelector(".mono").textContent;
    const versions = dialog.querySelector("[data-rollback-versions]");
    if (versions) versions.textContent = panel.dataset.version + " → " + panel.dataset.previous;
    openDialog(dialog,control);
  }
  if (data.close !== undefined) activeDialog.close();
  if (data.commit === "modified") {
    setPackageState(document.querySelector("[data-inspector]:not([hidden])"),"disabled");
    document.querySelector("[data-dc-id=mismatch-5]").hidden = true;
    const review = document.querySelector("[data-dc-id=review-modified]");
    review.hidden = true;
    const enable = document.createElement("button");
    enable.className = "btn";
    enable.dataset.action = "toggle";
    enable.textContent = "Включить";
    review.after(enable);
    activeDialog.removeAttribute("data-auto");
    activeDialog.close();
    enable.focus();
  }
  if (data.commit === "remove") {
    const row = document.querySelector('[data-select][aria-current="true"]').closest("tr");
    const next = row.nextElementSibling ?? row.previousElementSibling;
    activeDialog.close();
    row.remove();
    manager.querySelector(".foot").textContent = `Установлено · ${manager.querySelectorAll("[data-select]").length}`;
    if (next) {
      selectPackage(next.querySelector("button").dataset.select,false);
      backToList();
    } else go("manager-empty");
  }
  if (data.commit === "rollback") {
    const row = document.querySelector('[data-select][aria-current="true"]').closest("tr");
    const detail = document.querySelector("[data-inspector]:not([hidden])");
    const version = detail.dataset.previous;
    row.cells[1].textContent = version;
    detail.querySelector("[data-current-version]").textContent = version;
    detail.dataset.previous = detail.dataset.version;
    detail.dataset.version = version;
    activeDialog.close();
  }
  if (data.start !== undefined) selectRange(control);
  if (data.windowStep) switchWindow(Number(data.windowStep));
  if (data.viewer) {
    for (const item of document.querySelectorAll("[data-viewer]")) item.setAttribute("aria-pressed", item === control);
  }
  if (data.openViewer !== undefined) {
    const target = document.querySelector('[data-viewer][aria-pressed="true"]').dataset.viewer;
    if (target === "builtin-text" || target === "text") {
      document.querySelector("[data-viewer-label]").textContent =
        target === "text" ? "Просмотр исходников · 1.2.1" : "Встроенный просмотр · Текст";
      activeDialog.close();
    } else go("viewer-" + target);
  }
  if (data.reason) {
    for (const failure of document.querySelectorAll("[data-failure]")) failure.hidden = failure.dataset.failure !== data.reason;
    for (const reason of document.querySelectorAll("[data-reason]")) reason.setAttribute("aria-pressed", reason === control);
  }
});
document.addEventListener("keydown", (event) => {
  const group = event.target.closest("[data-select], [data-start], [data-viewer]");
  const direction = {ArrowDown:1,ArrowUp:-1}[event.key];
  if (group && direction) {
    const selector = group.matches("[data-select]") ? "[data-select]" : group.matches("[data-start]") ? "[data-start]" : "[data-viewer]";
    const controls = Array.from(document.querySelectorAll(selector));
    controls[(controls.indexOf(group)+direction+controls.length)%controls.length].focus();
    event.preventDefault();
  }
  if (!activeDialog && event.key === "Escape" && narrow() && manager?.dataset.panel === "detail") backToList();
});
