import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { connect as connectSocket } from "node:net";
import { access, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const FOR_TESTING = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const list = async dir => (await readdir(dir).catch(() => [])).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));

/** Браузеры, уже скачанные Playwright (им пользуется и сам BB) и Puppeteer. Новые версии первыми, сами ничего не скачиваем. */
async function cachedBrowsers(home) {
  const found = [];
  const playwright = join(home, process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  const builds = (await list(playwright)).filter(name => /^chromium(?:_headless_shell)?-\d+$/u.test(name));
  const puppeteer = join(home, ".cache/puppeteer/chrome");
  for (const folder of [...builds.map(name => join(playwright, name)), ...(await list(puppeteer)).map(name => join(puppeteer, name))]) {
    for (const name of (await list(folder)).filter(one => one.startsWith("chrome-"))) {
      for (const file of ["chrome-headless-shell", FOR_TESTING, "Chromium.app/Contents/MacOS/Chromium", "chrome"]) found.push(join(folder, name, file));
    }
  }
  return found;
}

export async function findChrome(home, override) {
  if (override === null) return null;
  const apps = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"]
    .flatMap(name => ["/Applications", join(home, "Applications")].map(dir => join(dir, `${name}.app/Contents/MacOS/${name}`)));
  const paths = [override, ...apps, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", ...await cachedBrowsers(home)];
  for (const path of paths) {
    if (path && await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  return null;
}

export function targetURL(origin, path) {
  if (!/^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/u.test(path)) throw Error("outside_loopback");
  const url = new URL(path, origin);
  if (url.origin !== origin) throw Error("outside_loopback");
  return url;
}

function forwardedHeaders(incoming, target) {
  const { "proxy-connection": _connection, "proxy-authorization": _authorization, ...headers } = incoming.headers;
  return { ...headers, host: target.host };
}

function relay(client, upstream, head) {
  client.once("close", () => upstream.destroy());
  client.once("error", () => upstream.destroy());
  upstream.once("error", () => client.destroy());
  upstream.once("close", () => client.destroy());
  if (head.length) upstream.write(head);
  client.pipe(upstream);
  upstream.pipe(client);
}

/** Chrome посылает в прокси и loopback. У туннеля всегда адрес стенда, а не адрес из запроса. */
function localProxy(origin) {
  const target = new URL(origin);
  const sockets = new Set();
  const local = createServer((incoming, outgoing) => {
    const url = URL.parse(incoming.url);
    if (url?.origin !== origin || url.username || url.password) { outgoing.destroy(); return; }
    const upstream = request(url, { method: incoming.method, headers: forwardedHeaders(incoming, target) }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    outgoing.once("close", () => upstream.destroy());
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  local.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  local.on("connect", (incoming, client, head) => {
    if (incoming.url !== target.host) { client.destroy(); return; }
    const host = target.hostname.replace(/^\[|\]$/gu, "");
    const upstream = connectSocket({ host, port: Number(target.port || 80) });
    upstream.once("connect", () => client.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
    relay(client, upstream, head);
  });
  local.on("upgrade", (incoming, client, head) => {
    const url = URL.parse(incoming.url);
    if (!url || (url.origin !== origin && url.origin !== origin.replace(/^http:/u, "ws:")) ||
      url.username || url.password || incoming.method !== "GET" || incoming.headers.upgrade?.toLowerCase() !== "websocket") {
      client.destroy();
      return;
    }
    // URL запроса даёт только путь. Адрес соединения берём из уже подтверждённого origin.
    const destination = new URL(origin);
    destination.pathname = url.pathname;
    destination.search = url.search;
    const upstream = request(destination, { headers: forwardedHeaders(incoming, target) });
    client.once("close", () => upstream.destroy());
    client.once("error", () => upstream.destroy());
    upstream.once("error", () => client.destroy());
    upstream.once("response", response => { response.destroy(); client.destroy(); });
    upstream.once("upgrade", (response, socket, first) => {
      client.write("HTTP/1.1 101 Switching Protocols\r\n" +
        response.rawHeaders.map((header, index) => index % 2 === 0 ? header + ": " : header + "\r\n").join("") + "\r\n");
      client.write(first);
      relay(client, socket, head);
    });
    upstream.end();
  });
  return {
    listen: () => new Promise((resolve, reject) => {
      local.once("error", reject);
      local.listen(0, "127.0.0.1", () => resolve(local.address().port));
    }),
    close() {
      local.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

const ACTION_MS = 4_000;
const DISPLAY = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };

function pipe(child, observe) {
  const outgoing = child.stdio[3];
  const pending = new Map();
  let next = 0;
  let closed = false;
  let buffered = "";
  function disconnect() {
    closed = true;
    for (const settle of pending.values()) settle(Error("chrome_closed"));
  }
  child.once("error", disconnect);
  child.once("exit", disconnect);
  outgoing.on("error", disconnect);
  const incoming = child.stdio[4];
  incoming.on("error", disconnect);
  incoming.once("end", disconnect);
  incoming.setEncoding("utf8").on("data", chunk => {
    if (closed) return;
    buffered += chunk;
    if (buffered.length > 12 * 1024 * 1024) return disconnect();
    const packets = buffered.split("\0");
    buffered = packets.pop();
    for (const raw of packets) {
      try {
        const message = JSON.parse(raw);
        if (typeof message.id === "number") pending.get(message.id)?.(message.error && Error("chrome_command"), message.result);
        else observe(message);
      } catch { disconnect(); }
    }
  });
  return (method, params = {}, sessionId, timeout = ACTION_MS) => new Promise((resolve, reject) => {
    if (closed) return reject(Error("chrome_closed"));
    const id = ++next;
    const settle = (error, value) => {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => settle(Error("chrome_timeout")), timeout);
    pending.set(id, settle);
    outgoing.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

function trackPage(textLimit) {
  let load;
  let session;
  let acceptDialog;
  let dialog;
  const observe = ({ sessionId, method, params }) => {
    if (!session || sessionId !== session) return;
    if (method === "Page.javascriptDialogOpening") {
      dialog = params.message.length <= textLimit ? params.message : "Текст диалога слишком длинный";
      void acceptDialog();
    }
    if (!load) return;
    if (method === "Network.responseReceived" && params.type === "Document") {
      load.status.set(params.loaderId, params.response.status);
    }
    if (method === "Page.lifecycleEvent" && params.name === "DOMContentLoaded") load.ready.add(params.loaderId);
  };
  return {
    observe,
    bind(id, send) {
      session = id;
      acceptDialog = () => send("Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined);
    },
    takeDialog() {
      const saved = dialog;
      dialog = undefined;
      return saved;
    },
    async navigate(send, url) {
      const current = load = { status: new Map(), ready: new Set() };
      try {
        const { loaderId, errorText } = await send("Page.navigate", { url });
        if (errorText) throw Error("navigation_failed");
        if (!loaderId) return { ok: true };
        await poll(() => current.ready.has(loaderId));
        const status = current.status.get(loaderId);
        return status === undefined ? { ok: true } : { ok: true, status };
      } finally { load = undefined; }
    },
  };
}

async function poll(read, limit = Date.now() + ACTION_MS) {
  while (Date.now() < limit) {
    const value = await read();
    if (value) return value;
    await wait(50);
  }
  throw Error("action_timeout");
}

function evaluate(send, source, args = [], timeout = ACTION_MS) {
  return send("Runtime.evaluate", { expression: `(${source})(...${JSON.stringify(args)})`, returnByValue: true }, timeout)
    .then(({ result, exceptionDetails }) => {
      if (exceptionDetails) throw Error("browser_expression");
      return result.value;
    });
}

function prepareElement(selector, action) {
  const node = document.querySelector(selector);
  if (!node) return null;
  const style = getComputedStyle(node);
  if (node.matches(":disabled") || style.visibility !== "visible" || !node.getClientRects().length) return null;
  node.scrollIntoView({ block: "center", inline: "center" });
  if (action !== "click") {
    node.focus();
    if (document.activeElement !== node) return null;
    if (action === "fill") {
      if (node.readOnly) return null;
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.select();
      else if (node.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } else return null;
    }
    return true;
  }
  const rect = node.getBoundingClientRect();
  const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
  const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
  return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}

const keyCodes = { Tab: 9, Enter: 13, Space: 32, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Backspace: 8 };

async function press(send, code) {
  const key = code === "Space" ? " " : code;
  const text = code === "Enter" ? "\r" : code === "Space" ? " " : undefined;
  const params = { windowsVirtualKeyCode: keyCodes[code], code, key };
  await send("Input.dispatchKeyEvent", { ...params, type: text ? "keyDown" : "rawKeyDown", text });
  await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
}

async function actOnElement(send, action, textLimit) {
  if (action.kind === "text") {
    const value = await poll(() => evaluate(send, (selector, max) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const text = node.textContent ?? "";
      return { text: new TextEncoder().encode(text).length <= max ? text : null };
    }, [action.selector, textLimit]));
    return value.text === null ? { ok: false, reason: "output_too_large" } : { ok: true, text: value.text };
  }
  const limit = Date.now() + ACTION_MS;
  const found = await poll(() => evaluate(send, prepareElement, [action.selector, action.kind], Math.max(1, limit - Date.now())), limit);
  if (action.kind === "click") {
    await send("Input.dispatchMouseEvent", { ...found, type: "mousePressed", button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { ...found, type: "mouseReleased", button: "left", clickCount: 1 });
  }
  if (action.kind === "press") await press(send, action.key);
  if (action.kind === "fill") {
    if (action.value) await send("Input.insertText", { text: action.value });
    else await press(send, "Backspace");
    await evaluate(send, selector => {
      document.querySelector(selector)?.dispatchEvent(new Event("change", { bubbles: true }));
    }, [action.selector]);
  }
  return { ok: true };
}

const stopGroup = (child, signal) => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, signal); } catch { /* Chrome уже вышел */ }
};

export function browserFor(executable, origin, root, env, limits) {
  const proxy = localProxy(origin);
  const page = trackPage(limits.text);
  let child;
  let opening;
  let closed = false;

  async function connect() {
    const proxyPort = await proxy.listen();
    if (closed) { proxy.close(); throw Error("stopped"); }
    child = spawn(executable, [
      "--headless", "--remote-debugging-pipe", `--user-data-dir=${join(root, "profile")}`, "--no-first-run", "--no-default-browser-check",
      "--password-store=basic", "--use-mock-keychain", "--disable-quic", "--dns-prefetch-disable", "--disable-background-networking",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--proxy-bypass-list=<-loopback>", `--proxy-server=http://127.0.0.1:${proxyPort}`, "about:blank",
    ], { env, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    const call = pipe(child, page.observe);
    const { targetId } = await call("Target.createTarget", { url: "about:blank" }, undefined, 7_000);
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params, timeout) => call(method, params, sessionId, timeout);
    page.bind(sessionId, send);
    await Promise.all([send("Page.enable"), send("Page.setLifecycleEventsEnabled", { enabled: true }),
      send("Network.enable"), send("Network.setBypassServiceWorker", { bypass: true }),
      send("Emulation.setDeviceMetricsOverride", DISPLAY)]);
    return send;
  }

  return {
    takeDialog: page.takeDialog,
    async act(action) {
      if (!executable) return { ok: false, reason: "browser_unavailable" };
      const send = await (opening ??= connect()).catch(() => undefined);
      if (!send) return { ok: false, reason: "browser_start_failed" };
      if (action.kind === "open") return page.navigate(send, targetURL(origin, action.path).href);
      if (await evaluate(send, () => location.origin) !== origin) return { ok: false, reason: "open_page_first" };
      if (action.kind === "shot") {
        const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        return Buffer.from(data, "base64").length <= limits.shot ? { ok: true, png: data } : { ok: false, reason: "shot_too_large" };
      }
      return actOnElement(send, action, limits.text);
    },
    async close() {
      closed = true;
      proxy.close();
      if (!child) return;
      stopGroup(child, "SIGTERM");
      await wait(300);
      stopGroup(child, "SIGKILL");
    },
  };
}
