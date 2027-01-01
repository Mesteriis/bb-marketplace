import { createServer } from "node:http";
import { connect } from "node:net";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { afterEach, expect, it, vi } from "vitest";
import { createSandbox, type Sandbox } from "../../../tests/support/p3c-repo-facts.ts";
import { createLiveHostHandlers } from "./live-host.ts";
import { readLivePrograms } from "./live-program.ts";

const directories: Sandbox[] = [];
afterEach(() => { for (const sandbox of directories.splice(0)) sandbox.close(); });

async function world({ leaseMs = 8_000, ttlMs = 30_000, chrome = null as string | null, listen = "127.0.0.1", other = "127.0.0.1",
  delayMs = 0, readyMs = 5_000, pollMs = 2_500, longLog = false, busyOnce = false } = {}) {
  const git = createSandbox();
  directories.push(git);
  const root = git.path();
  const repo = await git.repo("project");
  git.write(join(repo, "server.cjs"), `const http = require('node:http');
    process.on('SIGTERM', () => {});
    require('node:fs').writeFileSync('test.pid', String(process.pid));
    ${busyOnce ? "const fs = require('node:fs'); if (!fs.existsSync('../busy')) { fs.writeFileSync('../busy', ''); console.error('Error: listen EADDRINUSE: address already in use'); process.exit(1); }" : ""}
    ${longLog ? "console.log('НАЧАЛО-УСТАНОВКИ' + 'x'.repeat(70 * 1024)); console.log('ХВОСТ-УСТАНОВКИ');" : ""}
    setTimeout(() => http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/redirect') {
        res.writeHead(302, { location: 'http://127.0.0.1:' + Number(url.searchParams.get('neighbor')) + '/redirected' });
        return res.end();
      }
      if (url.pathname === '/echo') {
        let body = ''; req.on('data', part => body += part);
        return req.on('end', () => { res.statusCode = 201; res.end([req.method, req.headers['content-type'], body].join(' ')); });
      }
      if (url.pathname === '/slow') return setTimeout(() => res.end('Медленно'), 1300);
      if (url.pathname === '/drop') return req.socket.destroy();
      if (url.pathname !== '/window') return res.end('Пробный ответ');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<h1>Пробное окно</h1><img src="http://127.0.0.1:' + Number(url.searchParams.get('neighbor')) + '/image"><canvas id="sheet"></canvas>'
        + '<button onclick="paint()">Заполнить шумом</button><script>function paint(){const c=document.querySelector("canvas");c.width=1250;c.height=640;const g=c.getContext("2d");const b=g.createImageData(c.width,c.height);let n=321;for(let i=0;i<b.data.length;i+=4){n=(Math.imul(n,1664525)+1013904223)|0;b.data[i]=n>>>24;n=(Math.imul(n,1664525)+1013904223)|0;b.data[i+1]=n>>>24;n=(Math.imul(n,1664525)+1013904223)|0;b.data[i+2]=n>>>24;b.data[i+3]=255;}g.putImageData(b,0,0);}</script>');
    }).listen({port:+process.env.PORT, host:${JSON.stringify(listen)}, ipv6Only:${listen === "::1"}}), ${delayMs});`);
  const head = await git.commit(repo, "Пробный сервер");
  const neighbor = vi.fn();
  const spare = createServer((request, res) => { neighbor(request.url); res.end("Чужой процесс"); });
  await new Promise<void>(resolve => spare.listen({ port: 0, host: other, ipv6Only: other === "::1" }, resolve));
  const address = spare.address();
  if (!address || typeof address === "string") throw new Error("Порт теста не назначен");
  const occupied = address.port;
  const host = createLiveHostHandlers({ leaseMs, preferredPort: occupied, chrome, readyMs, pollMs });
  const controller = new AbortController();
  const context = { signal: controller.signal, experimental_paths: { dataDir: root } };
  const programs = await readLivePrograms();
  const start = () => host.liveStart({ id: "live-1", repository: repo, head, command: "node server.cjs", ready: "/", stop: null, ttlMs, programs }, context);
  const close = async () => { await host.liveStop({ id: "live-1" }); spare.close(); };
  return { root, occupied, host, start, close, controller, neighbor };
}

const isGone = async (port: number) => {
  // Не fetch: в Node закрытый на лету сокет бросает мимо обещания (setTypeOfService EINVAL).
  const socket = connect({ port, host: "127.0.0.1" });
  try { return await new Promise<boolean>(resolve => { socket.once("connect", () => resolve(false)); socket.once("error", () => resolve(true)); }); }
  finally { socket.destroy(); }
};

it("занятый порт не трогает, без браузера отвечает HTTP, после stop удаляет копию и профиль", async () => {
  const w = await world({ pollMs: 6_000, readyMs: 8_000 });
  try {
    const result = await w.start();
    expect(result).toMatchObject({ ok: true, browser: false });
    if (!result.ok || result.port === undefined) throw new Error("Пуск не вернул порт");
    expect(result.port).not.toBe(w.occupied);
    expect(await w.host.liveAct({ id: "live-1", act: { kind: "http", path: "/" } })).toEqual({ ok: true, status: 200, text: "Пробный ответ" });
    expect(await w.host.liveAct({ id: "live-1", act: { kind: "http", path: "/echo", method: "POST", type: "application/json", body: "{\"имя\":\"Проба\"}" } }))
      .toEqual({ ok: true, status: 201, text: "POST application/json {\"имя\":\"Проба\"}" });
    expect(await w.host.liveAct({ id: "live-1", act: { kind: "http", path: "/slow" } })).toEqual({ ok: true, status: 200, text: "Медленно" });
    expect(await w.host.liveAct({ id: "live-1", act: { kind: "http", path: "/drop" } })).toEqual({ ok: false, reason: "action_failed" });
    expect(await w.host.liveAct({ id: "live-1", act: { kind: "shot" } })).toEqual({ ok: false, reason: "browser_unavailable" });
    expect(await w.host.liveStop({ id: "live-1" })).toEqual({ ok: true });
    expect(await isGone(result.port)).toBe(true);
    expect(await (await fetch(`http://127.0.0.1:${w.occupied}/`)).text()).toBe("Чужой процесс");
    expect((await readdir(w.root)).filter(name => name.startsWith("imperium-live-"))).toEqual([]);
  } finally { await w.close(); }
});

it("чужой слушатель на всех адресах: приложение получает второй порт, а не отказ", async () => {
  const w = await world({ pollMs: 6_000, readyMs: 8_000, busyOnce: true });
  try {
    expect(await w.start()).toMatchObject({ ok: true, state: "ready" });
  } finally { await w.close(); }
});

it("поэтапный запуск дожидается условных 40 секунд и держит последние 64 КиБ вывода", async () => {
  // 50 мс теста = 1 с запуска. Готовность через 40 с, опрос каждые 20 с, срок 5 мин.
  const w = await world({ other: "::1", delayMs: 2_000, pollMs: 1_000, readyMs: 15_000, longLog: true });
  const id = "live-1";
  try {
    const first = await w.start();
    expect(first).toMatchObject({ ok: true, state: "starting" });
    expect(await w.host.liveAct({ id, act: { kind: "http", path: "/" } })).toEqual({ ok: false, reason: "not_ready" });
    expect(w.host.liveBeat({ id })).toEqual({ ok: true });
    const ready = await vi.waitFor(async () => {
      const current = await w.host.liveWait({ id });
      expect(current).toMatchObject({ ok: true, state: "ready" });
      return current;
    }, { timeout: 7_000 });
    expect(ready).toMatchObject({ ok: true, state: "ready", browser: false });
    expect(Buffer.byteLength(ready.text ?? "")).toBe(65536);
    expect(ready.text?.endsWith("ХВОСТ-УСТАНОВКИ\n")).toBe(true);
    expect(ready.text).not.toContain("НАЧАЛО-УСТАНОВКИ");
  } finally { await w.close(); }
});

it("отмена при starting убивает ещё работающий установщик и убирает его копию", async () => {
  const w = await world({ delayMs: 7_000, pollMs: 300, readyMs: 15_000 });
  const id = "live-1";
  try {
    expect(await w.start()).toMatchObject({ ok: true, state: "starting" });
    const dir = (await readdir(w.root)).find(name => name.startsWith("imperium-live-"));
    const getPid = async () => Number(await readFile(join(w.root, dir!, "copy", "test.pid"), "utf8"));
    await vi.waitFor(async () => expect(await getPid()).toBeGreaterThan(1));
    const pid = await getPid();
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(await w.host.liveStop({ id })).toEqual({ ok: true });
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    expect((await readdir(w.root)).filter(name => name.startsWith("imperium-live-"))).toEqual([]);
  } finally { await w.close(); }
});

it("после срока возвращает not_ready с хвостом даже после уборки копии", async () => {
  const w = await world({ delayMs: 6_000, pollMs: 350, readyMs: 1_000, longLog: true });
  try {
    expect(await w.start()).toMatchObject({ ok: true, state: "starting" });
    await vi.waitFor(async () => expect((await readdir(w.root)).filter(name => name.startsWith("imperium-live-"))).toEqual([]), { timeout: 5_000 });
    expect(await w.host.liveWait({ id: "live-1" })).toMatchObject({ ok: false, reason: "not_ready", text: expect.stringMatching(/ХВОСТ-УСТАНОВКИ\n$/u) });
  } finally { await w.close(); }
});

it.each([ ["0.0.0.0", "::1", true], ["::", "127.0.0.1", true], ["::1", "127.0.0.1", false], ["127.0.0.1", "::1", false] ] as const)(
  "слушатель %s проверяется через свой адрес, сосед %s не опрашивается", async (listen, other, all) => {
    const w = await world({ listen, other });
    try {
      const start = await w.start();
      expect(start).toMatchObject({ ok: true, state: "ready", listensAll: all });
      if (!all) expect(start).toMatchObject({ port: w.occupied });
      expect(await w.host.liveAct({ id: "live-1", act: { kind: "http", path: "/" } })).toEqual({ ok: true, status: 200, text: "Пробный ответ" });
      expect(w.neighbor).not.toHaveBeenCalled();
      const neighbor = other === "::1" ? "[::1]" : other;
      expect(await (await fetch(`http://${neighbor}:${w.occupied}/`)).text()).toBe("Чужой процесс");
    } finally { await w.close(); }
  },
);

const chrome = process.env.IMPERIUM_TEST_CHROME;
it.skipIf(!chrome)("Chromium на IPv6 не запрашивает соседний адрес и возвращает причину вместо PNG свыше 512 КиБ", async () => {
  const w = await world({ chrome: chrome!, leaseMs: 20_000, listen: "::1" });
  try {
    expect(await w.start()).toMatchObject({ ok: true, browser: true });
    const act = (act: Parameters<typeof w.host.liveAct>[0]["act"]) => w.host.liveAct({ id: "live-1", act });
    expect(await act({ kind: "open", path: `/window?neighbor=${w.occupied}` })).toEqual({ ok: true, status: 200 });
    expect(await act({ kind: "text", selector: "h1" })).toEqual({ ok: true, text: "Пробное окно" });
    const shot = await act({ kind: "shot" });
    expect(shot).toMatchObject({ ok: true, png: expect.stringMatching(/^iVBORw0KGgo/u) });
    const directory = (await readdir(w.root)).find(name => name.startsWith("imperium-live-"));
    expect(await readdir(join(w.root, directory!))).toContain("profile");
    expect(await act({ kind: "click", selector: "button" })).toEqual({ ok: true });
    expect(await act({ kind: "shot" })).toEqual({ ok: false, reason: "shot_too_large" });
    expect(await act({ kind: "open", path: `/redirect?neighbor=${w.occupied}` })).toEqual({ ok: false, reason: "action_failed" });
    expect(w.neighbor).not.toHaveBeenCalled();
    await w.close();
    expect((await readdir(w.root)).filter(name => name.startsWith("imperium-live-"))).toEqual([]);
  } finally { await w.close(); }
});

it.each(["срок", "потеря BB"])("после %s собственная группа и каталог исчезают", async (reason) => {
  const w = await world({ other: "::1", ...(reason === "срок" ? { ttlMs: 4_000 } : { leaseMs: 4_000 }) });
  try {
    const result = await w.start();
    expect(result).toMatchObject({ ok: true });
    if (!result.ok || result.port === undefined) throw new Error("Пуск не вернул порт");
    const port = result.port;
    await vi.waitFor(async () => {
      expect(await isGone(port)).toBe(true);
      expect((await readdir(w.root)).filter(name => name.startsWith("imperium-live-"))).toEqual([]);
    }, { timeout: 7_000 });
    expect(await (await fetch(`http://[::1]:${w.occupied}/`)).text()).toBe("Чужой процесс");
  } finally { await w.close(); }
});

it("SIGKILL родителя посреди сообщения закрывает канал сторожа и сразу останавливает сервер", async () => {
  const sandbox = createSandbox();
  directories.push(sandbox);
  const root = sandbox.path("imperium-live-crash");
  await mkdir(join(root, "copy"), { recursive: true });
  await writeFile(join(root, "copy", "server.cjs"), "require('node:fs').writeFileSync('test.pid', String(process.pid)); require('node:http').createServer((_q,r)=>r.end('Проба')).listen(+process.env.PORT, '127.0.0.1')");
  const watch = fileURLToPath(new URL("../../../assets/imperium-live.mjs", import.meta.url));
  const surrogate = String.raw`
    const { spawn } = require('node:child_process');
    const [watch, root] = process.argv.slice(1);
    const child = spawn(process.execPath, [watch, root, '20000', '30000'], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.once('data', chunk => {
      child.stdin.write('{"id":2,"operation"', () => process.stdout.write(chunk));
    });
    child.stdin.write(JSON.stringify({ id: 1, operation: 'start', input: { command: 'node server.cjs', ready: '/', stop: null, preferred: 0, chrome: null } }) + '\n');
  `;
  const parent = experimental_spawnHostProcess(process.execPath, ["-e", surrogate, watch, root], {
    env: { PATH: process.env.PATH, HOME: sandbox.path(), ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "ignore"], detached: true,
  });
  const lines = createInterface({ input: parent.stdout! });
  let fixture: { pid: number; port: number } | undefined;
  try {
    const raw = await new Promise<string>((resolve, reject) => {
      lines.once("line", resolve);
      lines.once("close", () => reject(new Error("Родитель завершился до готовности")));
    });
    const { answer } = JSON.parse(raw);
    expect(answer).toMatchObject({ ok: true });
    fixture = { pid: Number(await readFile(join(root, "copy", "test.pid"), "utf8")), port: answer.port };
    expect((await fetch(`http://127.0.0.1:${answer.port}/`)).status).toBe(200);
    parent.kill("SIGKILL");
    await vi.waitFor(async () => {
      expect(await isGone(answer.port)).toBe(true);
      expect(await readdir(sandbox.path())).not.toContain("imperium-live-crash");
    }, { timeout: 5_000 });
  } finally {
    lines.close();
    parent.kill("SIGKILL");
    if (fixture && !await isGone(fixture.port)) process.kill(fixture.pid, "SIGKILL");
  }
});
