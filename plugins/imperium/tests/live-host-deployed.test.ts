import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type entry from "../host.ts";
import { readLivePrograms } from "../src/adapters/bb/live-program.ts";
import type { LiveAction, LiveHostStart } from "../src/adapters/bb/live-contract.ts";
import { createSandbox } from "./support/p3c-repo-facts.ts";

const sandbox = createSandbox();
const payloadDir = sandbox.path("worker");
const dataDir = sandbox.path("data");
let host: ReturnType<typeof experimental_createHostEntryHarness<typeof entry.contract, {}>>;
let repo: string;
let head: string;

beforeAll(async () => {
  await mkdir(payloadDir);
  await mkdir(dataDir);
  const target = join(payloadDir, "host.js");
  if (process.env.IMPERIUM_DEPLOYED_HOST) await copyFile(process.env.IMPERIUM_DEPLOYED_HOST, target);
  else await build({ entryPoints: [fileURLToPath(new URL("../host.ts", import.meta.url))], outfile: target, bundle: true,
    platform: "node", format: "esm", banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);' } });
  expect(await readdir(payloadDir)).toEqual(["host.js"]);
  const isolated = await import(/* @vite-ignore */ pathToFileURL(target).href) as { default: typeof entry };
  host = experimental_createHostEntryHarness(isolated.default, { experimental_paths: { dataDir, tempDir: dataDir } });
  repo = await sandbox.repo("project");
  const react = await build({ stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    function Form() {
      const [value,set] = useState("");
      return React.createElement("form", {onSubmit: event => { event.preventDefault(); set("Отправлено: " + value); }},
        React.createElement("input", { id:"controlled", value, onChange: event => set(event.target.value) }),
        React.createElement("output", null, value));
    }
    createRoot(document.querySelector("main")).render(React.createElement(Form));` },
  bundle: true, minify: true, write: false, define: { "process.env.NODE_ENV": '"production"' } });
  await writeFile(join(repo, "react.js"), react.outputFiles[0]!.contents);
  sandbox.write(join(repo, "server.cjs"), `const fs = require('node:fs');
    let upgrades = 0;
    const server = require('node:http').createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    if(req.url === '/upgrades') return res.end(String(upgrades));
    if(req.url.startsWith('/sockets?')) {
      const { searchParams } = new URL(req.url, 'http://localhost');
      const neighbor = Number(searchParams.get('neighbor'));
      return res.end('<output id="own"></output><output id="neighbor"></output><output id="outside"></output><script>'
        + 'function listen(id,url){const target=document.getElementById(id); const ws=new WebSocket(url);'
        + 'ws.onmessage=event=>{target.textContent=event.data;ws.close()};ws.onerror=()=>target.textContent="закрыт";}'
        + 'listen("own","ws://"+location.host+"/sock");listen("neighbor","ws://127.0.0.1:' + neighbor + '/sock");'
        + 'listen("outside","ws://not-the-stand.invalid/sock");</script>');
    }
    if(req.url === '/dialog') return res.end('<button>Проверить</button><output></output><script>'
      + 'document.querySelector("button").onclick=()=>document.querySelector("output").textContent=confirm("Подтвердите действие") ? "Подтверждено" : "Отменено";</script>');
    if(req.url === '/react') return res.end('<main></main><script src="/react.js"></script>');
    if(req.url === '/react.js') {
      res.setHeader('content-type','application/javascript');
      return fs.createReadStream('react.js').pipe(res);
    }
    res.end('<input id="name"><button hidden>Проверить</button><output></output><script>'
      + 'const field=document.querySelector("input"), button=document.querySelector("button"), output=document.querySelector("output");'
      + 'field.addEventListener("input",e=>output.textContent=e.isTrusted ? "Введено" : "Синтетический ввод");'
      + 'field.addEventListener("change",()=>field.dataset.changed="1");'
      + 'button.addEventListener("click",e=>output.textContent=e.isTrusted && field.dataset.changed ? field.value : "Ошибка ввода");'
      + 'setTimeout(()=>button.hidden=false,1200);</script>');
    });
    server.on('upgrade', (req,socket) => {
      ++upgrades;
      const accept = require('node:crypto').createHash('sha1')
        .update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: '+accept+'\\r\\n\\r\\n');
      socket.write(Buffer.from([129,4,112,111,110,103]));
      socket.on('data',()=>socket.destroy());
    });
    server.listen(+process.env.PORT,process.argv[2] || '127.0.0.1');`);
  head = await sandbox.commit(repo, "Пробное окно");
}, 30_000);

afterAll(async () => { await host?.experimental_dispose(); sandbox.close(); });

const start = async (id: string, changes: Partial<LiveHostStart> = {}) => host.experimental_call("liveStart", {
  id, repository: repo, head, command: "node server.cjs", ready: "/", stop: null, ttlMs: 25_000, programs: await readLivePrograms(), ...changes,
});

it("отдельно отклоняет несовпадающую сумму, чужую вершину и упавшую команду", async () => {
  const [watch, browser] = await readLivePrograms();
  expect(await start("bad-program", { programs: [watch, { ...browser, sha256: "0".repeat(64) }] })).toEqual({ ok: false, reason: "program_unavailable" });
  expect(await start("bad-copy", { repository: payloadDir })).toEqual({ ok: false, reason: "copy_unavailable" });
  expect(await start("bad-head", { head: "0".repeat(40) })).toEqual({ ok: false, reason: "copy_head_changed" });
  try {
    expect(await start("bad-command", { command: "printf 'Причина'; exit 1" }))
      .toEqual({ ok: false, reason: "application_start_failed", text: "Причина" });
  } finally { await host.experimental_call("liveStop", { id: "bad-command" }); }
  expect(await readdir(dataDir)).toEqual([]);
});

it("одинокий host.js запускает Git-копию и обслуживает HTTP", async () => {
  try {
    expect(await start("http")).toMatchObject({ ok: true, state: "ready" });
    expect(await host.experimental_call("liveAct", { id: "http", act: { kind: "http", path: "/" } })).toMatchObject({ ok: true, status: 200 });
  } finally { await host.experimental_call("liveStop", { id: "http" }); }
  expect(await readdir(dataDir)).toEqual([]);
});

it("одинокий host.js вводит текст, нажимает кнопку и снимает окно", async ({ skip }) => {
  if (process.env.IMPERIUM_TEST_CHROME) vi.stubEnv("IMPERIUM_CHROME", process.env.IMPERIUM_TEST_CHROME);
  const id = "browser";
  const act = (act: LiveAction) => host.experimental_call("liveAct", { id, act });
  try {
    const ready = await start(id);
    expect(ready).toMatchObject({ ok: true, state: "ready" });
    if (ready.ok && !ready.browser) skip("Chrome не установлен");
    expect(await act({ kind: "open", path: "/" })).toEqual({ ok: true, status: 200 });
    expect(await act({ kind: "fill", selector: "#name", value: "Проба" })).toEqual({ ok: true });
    expect(await act({ kind: "text", selector: "output" })).toEqual({ ok: true, text: "Введено" });
    expect(await act({ kind: "click", selector: "button" })).toEqual({ ok: true });
    expect(await act({ kind: "text", selector: "output" })).toEqual({ ok: true, text: "Проба" });
    expect(await act({ kind: "shot" })).toMatchObject({ ok: true, png: expect.stringMatching(/^iVBORw0KGgo/u) });
    expect(await act({ kind: "http", path: "/upgrades" })).toEqual({ ok: true, status: 200, text: "0" });
    expect(await act({ kind: "open", path: "/react" })).toEqual({ ok: true, status: 200 });
    expect(await act({ kind: "fill", selector: "#controlled", value: "React" })).toEqual({ ok: true });
    expect(await act({ kind: "text", selector: "output" })).toEqual({ ok: true, text: "React" });
    expect(await act({ kind: "press", selector: "#controlled", key: "Enter" })).toEqual({ ok: true });
    expect(await act({ kind: "text", selector: "output" })).toEqual({ ok: true, text: "Отправлено: React" });
  } finally { await host.experimental_call("liveStop", { id }); vi.unstubAllEnvs(); }
  expect(await readdir(dataDir)).toEqual([]);
}, 25_000);

it.for(["127.0.0.1", "::1"])("Chrome пропускает WebSocket стенда на %s и отклоняет соседний порт и внешний адрес", async (listen, { skip }) => {
  if (process.env.IMPERIUM_TEST_CHROME) vi.stubEnv("IMPERIUM_CHROME", process.env.IMPERIUM_TEST_CHROME);
  const seen = vi.fn();
  const spare = createServer();
  spare.on("connection", socket => { seen(); socket.destroy(); });
  await new Promise<void>(resolve => spare.listen(0, "127.0.0.1", resolve));
  const address = spare.address();
  const id = "sockets";
  const act = (act: LiveAction) => host.experimental_call("liveAct", { id, act });
  try {
    const ready = await start(id, { command: `node server.cjs ${listen}` });
    expect(ready).toMatchObject({ ok: true, state: "ready" });
    if (ready.ok && !ready.browser) skip("Chrome не установлен");
    if (!address || typeof address === "string") throw Error("Нет порта соседа");
    expect(await act({ kind: "open", path: `/sockets?neighbor=${address.port}` })).toEqual({ ok: true, status: 200 });
    await vi.waitFor(async () => {
      expect(await act({ kind: "text", selector: "#own" })).toEqual({ ok: true, text: "pong" });
      expect(await act({ kind: "text", selector: "#neighbor" })).toEqual({ ok: true, text: "закрыт" });
      expect(await act({ kind: "text", selector: "#outside" })).toEqual({ ok: true, text: "закрыт" });
    });
    expect(await act({ kind: "http", path: "/upgrades" })).toEqual({ ok: true, status: 200, text: "1" });
    expect(seen).not.toHaveBeenCalled();
  } finally { await host.experimental_call("liveStop", { id }); spare.close(); vi.unstubAllEnvs(); }
});

it("Chrome принимает confirm и возвращает его текст только в ответе на нажатие", async ({ skip }) => {
  if (process.env.IMPERIUM_TEST_CHROME) vi.stubEnv("IMPERIUM_CHROME", process.env.IMPERIUM_TEST_CHROME);
  const id = "dialog";
  const act = (act: LiveAction) => host.experimental_call("liveAct", { id, act });
  try {
    const ready = await start(id);
    expect(ready).toMatchObject({ ok: true, state: "ready" });
    if (ready.ok && !ready.browser) skip("Chrome не установлен");
    expect(await act({ kind: "open", path: "/dialog" })).toEqual({ ok: true, status: 200 });
    expect(await act({ kind: "click", selector: "button" })).toEqual({ ok: true, dialog: "Подтвердите действие" });
    expect(await act({ kind: "text", selector: "output" })).toEqual({ ok: true, text: "Подтверждено" });
  } finally { await host.experimental_call("liveStop", { id }); vi.unstubAllEnvs(); }
});
