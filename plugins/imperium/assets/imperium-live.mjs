import { execFile, spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { browserFor, findChrome, targetURL } from "./imperium-live-browser.mjs";

const [root, leaseText, ttlText] = process.argv.slice(2);
const leaseMs = Number(leaseText);
const textLimit = 64 * 1024;
const shotLimit = 512 * 1024;
const io = createInterface({ input: process.stdin, crlfDelay: Infinity });
const inspect = promisify(execFile);
const no = reason => ({ ok: false, reason });
let lease, task, stopCommand, browser, origin, env, closing;
const lifetime = setTimeout(() => stop(), Number(ttlText));
const logs = logBuffer();

function send(id, answer) {
  return new Promise(resolve => process.stdout.write(JSON.stringify({ id, answer }) + "\n", resolve));
}

function renew() {
  if (closing) return;
  clearTimeout(lease);
  lease = setTimeout(() => stop(), leaseMs);
}

function reserved(preferred = 0, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once("error", error => {
      if (preferred && error.code === "EADDRINUSE" && host === "127.0.0.1") resolve(reserved(preferred, "::1"));
      else if (preferred && ["EADDRINUSE", "EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)) resolve(reserved());
      else reject(error);
    });
    socket.listen({ host, port: preferred, ipv6Only: host === "::1" }, () => resolve(socket));
  });
}

function interrupt(child, signal) {
  if (child?.pid === undefined) return;
  try { process.kill(-child.pid, signal); } catch { /* группа уже вышла */ }
}

async function end(child) {
  if (!child) return;
  interrupt(child, "SIGTERM");
  await wait(300);
  interrupt(child, "SIGKILL");
}

function launch(command, capture) {
  const child = spawn("/bin/sh", ["-c", command.replaceAll("{PORT}", env.PORT)], {
    cwd: join(root, "copy"), env, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  child.on("error", () => {});
  for (const stream of [child.stdout, child.stderr]) stream.on("data", capture);
  return child;
}

function logBuffer() {
  const tail = Buffer.alloc(textLimit);
  let end = 0;
  let length = 0;
  return {
    capture(chunk) {
      const last = chunk.subarray(Math.max(0, chunk.length - tail.length));
      const first = Math.min(last.length, tail.length - end);
      last.copy(tail, end, 0, first);
      last.copy(tail, 0, first);
      length = Math.min(tail.length, length + last.length);
      end = (end + last.length) % tail.length;
    },
    text() {
      if (length < tail.length) return tail.toString("utf8", 0, length);
      const bytes = Buffer.concat([tail.subarray(end), tail.subarray(0, end)]);
      let start = 0;
      while (start < bytes.length && (bytes[start] & 0xC0) === 0x80) start++;
      return bytes.toString("utf8", start);
    },
  };
}

async function groupMatches(pid, group) {
  const result = await inspect("ps", ["-o", "pgid=", "-p", pid], { timeout: 500, env }).catch(() => undefined);
  return Number(result?.stdout.trim()) === group;
}

async function listeners(port) {
  const lsof = await inspect(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
    ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fptn"], { timeout: 900, env }).catch(error => error.code === 1 ? { stdout: "" } : undefined);
  if (!lsof) return undefined;
  const found = [];
  let pid, family;
  for (const line of lsof.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    if (line.startsWith("f")) family = undefined;
    if (line.startsWith("t")) family = line.slice(1);
    if (line.startsWith("n") && pid) found.push({ pid, family, name: line.slice(1) });
  }
  return found;
}

function endpoint({ family, name }, port) {
  if (!name.endsWith(`:${port}`) || (family !== "IPv4" && family !== "IPv6")) return undefined;
  const address = name.slice(0, -(String(port).length + 1));
  const host = family === "IPv6" ? "[::1]" : "127.0.0.1";
  const listensAll = address === "*" || address === (family === "IPv6" ? "[::]" : "0.0.0.0");
  return address === host || listensAll ? { origin: `http://${host}:${port}`, listensAll } : undefined;
}

async function ownListeners(port, child) {
  const seen = await listeners(port);
  if (!seen) return no("listener_unverified");
  const owners = await Promise.all(seen.map(({ pid }) => child.pid && groupMatches(pid, child.pid)));
  const foreign = new Set(seen.filter((_, i) => !owners[i]).map(({ family }) => family));
  const ours = seen.filter((_, i) => owners[i]);
  const routes = [];
  let listensAll = false;
  for (const listener of ours) {
    const route = endpoint(listener, port);
    if (!route) return no("listener_not_loopback");
    listensAll ||= route.listensAll;
    if (!foreign.has(listener.family) && !foreign.has(undefined)) routes.push(route.origin);
  }
  return { ok: true, routes, listensAll, foreign: foreign.size > 0 };
}

/** Не fetch: в Node закрытый на лету сокет бросает мимо обещания и уронил бы сторожа. */
function http({ path, method = "GET", type, body }, at = origin, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const headers = body === undefined ? {} : { "content-type": type ?? "application/json", "content-length": Buffer.byteLength(body) };
    const call = request(targetURL(at, path), { method, headers, agent: false, signal: AbortSignal.timeout(timeout) }, response => {
      const parts = [];
      let bytes = 0;
      response.on("data", part => {
        bytes += part.length;
        if (bytes > textLimit) { resolve(no("output_too_large")); call.destroy(); return; }
        parts.push(part);
      });
      response.once("error", reject);
      response.once("end", () => resolve({ ok: true, status: response.statusCode, text: Buffer.concat(parts).toString("utf8") }));
    });
    call.on("error", reject);
    call.end(body);
  });
}

/** Готовность — первые заголовки 2xx: страница может отдавать тело бесконечно. */
function answers(path, at) {
  return new Promise(resolve => {
    const call = request(targetURL(at, path), { agent: false, signal: AbortSignal.timeout(1_000) }, response => {
      resolve(response.statusCode >= 200 && response.statusCode < 300);
      response.on("error", () => {});
      call.destroy();
    });
    call.on("error", () => resolve(false));
    call.end();
  });
}

// Чужой слушатель на всех адресах не виден проверкой loopback: о занятом порте говорит само приложение.
const BUSY_PORT = /EADDRINUSE|address already in use/iu;

async function readiness(port, child, path, limit) {
  while (!closing && child.exitCode === null && child.signalCode === null && Date.now() < limit) {
    const state = await ownListeners(port, child);
    if (!state.ok) return state;
    for (const at of state.routes) {
      if (await answers(path, at) && !closing && Date.now() < limit) return { ok: true, origin: at, listensAll: state.listensAll };
    }
    await wait(200);
  }
  const stopped = child.exitCode !== null || child.signalCode !== null;
  const last = stopped && await ownListeners(port, child);
  return no(last?.foreign || (stopped && BUSY_PORT.test(logs.text())) ? "port_in_use" : stopped ? "application_start_failed" : "not_ready");
}

async function startOnPort(input, wanted, chrome, limit) {
  const socket = await reserved(wanted);
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  if (closing) return no("stopped");
  env.PORT = String(port);
  stopCommand = input.stop;
  task = launch(input.command, logs.capture);
  const state = await readiness(port, task, input.ready, limit);
  if (!state.ok) return { ...state, text: logs.text() };
  origin = state.origin;
  browser = browserFor(chrome, origin, root, env, { text: textLimit, shot: shotLimit });
  task.once("exit", stop);
  return { ok: true, state: "ready", port, browser: chrome !== null, listensAll: state.listensAll, text: logs.text() };
}

async function start(input) {
  const home = join(root, "home");
  const temp = join(root, "temp");
  await Promise.all([mkdir(home), mkdir(temp)]);
  env = { PATH: process.env.PATH, HOME: home, TMPDIR: temp, CI: "1", HOST: "127.0.0.1", GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(home, ".config") };
  const chrome = await findChrome(process.env.HOME ?? home, input.chrome);
  const limit = Date.now() + (input.readyMs ?? 300_000);
  const first = await startOnPort(input, input.preferred, chrome, limit);
  if (first.ok || first.reason !== "port_in_use" || closing) return first;
  await end(task);
  return startOnPort(input, 0, chrome, limit);
}

async function cleanup() {
  clearTimeout(lease);
  clearTimeout(lifetime);
  const closingBrowser = browser?.close().catch(() => undefined);
  if (task && stopCommand) {
    const child = launch(stopCommand, () => {});
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), wait(700)]);
    await end(child);
  }
  await end(task);
  if (closingBrowser) await Promise.race([closingBrowser, wait(8_000)]);
  await rm(root, { force: true, recursive: true, maxRetries: 3 });
}

function shutdown() {
  closing ??= cleanup().catch(() => undefined);
  return closing.then(() => { io.close(); process.stdin.destroy(); });
}

async function dispatch({ id, operation, input }) {
  if (operation === "beat") { renew(); return; }
  if (operation === "hello") { await send(id, { ok: true }); return; }
  if (operation === "stop") {
    await shutdown();
    await send(id, { ok: true });
    process.exit(0);
  }
  if (closing) { await send(id, no("stopped")); return; }
  if (operation === "progress") {
    await send(id, { ok: true, state: "starting", text: logs.text() });
    return;
  }
  if (operation === "start") {
    const answer = await start(input).catch(() => no("start_failed"));
    await send(id, answer);
    if (!answer.ok) { await shutdown(); process.exit(0); }
    return;
  }
  const state = browser && task && await ownListeners(Number(env.PORT), task);
  const ready = state?.ok && state.routes.includes(origin);
  const answer = ready ? await (input.kind === "http" ? http(input) : browser.act(input)).catch(() => no("action_failed")) : no("not_ready");
  const dialog = browser?.takeDialog();
  await send(id, closing ? no("stopped") : dialog === undefined ? answer : { ...answer, dialog });
}

const stop = () => { if (!closing) void shutdown().then(() => process.exit(0)); };
process.on("SIGTERM", stop);
// Любая неожиданная ошибка сторожа убирает приложение, а не оставляет его без присмотра.
process.on("uncaughtException", stop);
process.on("unhandledRejection", stop);
process.on("SIGINT", stop);
process.stdout.on("error", stop);
io.on("close", stop);
io.on("line", line => {
  try { void dispatch(JSON.parse(line)).catch(stop); }
  catch { stop(); } // При падении родителя последняя строка может оборваться посреди JSON.
});
renew();
