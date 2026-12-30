import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { killProcess } from "../check-processes.ts";
import { graphScratch } from "./scratch.ts";

export interface ToolRelease {
  readonly id: "ast-bro" | "graphicle";
  readonly version: string;
  readonly url: string;
  readonly archiveSha: string;
  readonly binarySha: string;
  readonly member: string;
}
export const releases = {
  "ast-bro": { id: "ast-bro", name: "ast-bro", license: "MIT", version: "4.14.1", member: "ast-bro",
    url: "https://github.com/aeroxy/ast-bro/releases/download/4.14.1/ast-bro-macos-arm64.zip",
    archiveSha: "659caf8bd7b35c8adfad9663b93b05f4ca90f4a4845822edb5ad42531bbba934",
    binarySha: "9be09a2b127bfd83b76afc9e44938b58d345e62865350006a90eb460808edd27" },
  graphicle: { id: "graphicle", name: "graphicle", license: "Apache-2.0", version: "0.1.29", member: "graphicle-0.1.29-aarch64-apple-darwin/graphicle-graph",
    url: "https://github.com/Graphicle-AI/graphicle/releases/download/v0.1.29/graphicle-0.1.29-aarch64-apple-darwin.tar.gz",
    archiveSha: "269e05f5a98587338f6721f17954becba650a6575ae9bf6610095d5c4c3a24d2",
    binarySha: "354e8953fbf18cb48dc015350f3a268383b7238c2e1ec5cbb63cf8730bbf1eaf" },
} as const satisfies Record<string, ToolRelease & { readonly name: string; readonly license: string }>;

export type ToolId = keyof typeof releases;
const MAX_PACKAGE = 160 * 1024 * 1024;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const supported = (platform: NodeJS.Platform = process.platform, arch: string = process.arch) => platform === "darwin" && arch === "arm64";
export const toolPath = (root: string, id: ToolId) => join(root, "bin", id);
const installed = new Map<string, { signature: string; sha: string }>();

/** Сверяем содержимое при первом запуске процесса хоста и при замене файла. */
export async function verifiedTool(root: string, release: ToolRelease, fresh = false): Promise<string | undefined> {
  const path = toolPath(root, release.id);
  try {
    if (!(await lstat(join(root, "bin"))).isDirectory()) return undefined;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || stat.size > BigInt(MAX_PACKAGE) || (stat.mode & 0o100n) === 0n) return undefined;
      const signature = [stat.dev, stat.ino, stat.size, stat.ctimeNs].join(":");
      const prior = installed.get(path);
      if (!fresh && prior?.signature === signature && prior.sha === release.binarySha) return path;
      if (hash(await file.readFile()) !== release.binarySha) return undefined;
      installed.set(path, { signature, sha: release.binarySha });
      return path;
    } finally { await file.close(); }
  } catch { return undefined; }
}

async function download(url: string, signal: AbortSignal): Promise<Buffer> {
  for (let redirects = 0; redirects < 5; redirects++) {
    const target = new URL(url);
    if (target.protocol !== "https:" || !["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(target.hostname)) {
      throw new Error("Адрес выпуска не разрешён");
    }
    const response = await fetch(url, { signal, redirect: "manual", credentials: "omit" });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      await response.body?.cancel();
      if (next === null) break;
      url = new URL(next, url).href;
      continue;
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      break;
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks, size);
        size += value.byteLength;
        if (size > MAX_PACKAGE) throw new Error("Архив слишком велик");
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => undefined); }
  }
  throw new Error("Выпуск не скачался");
}

async function extract(archive: string, release: ToolRelease, signal: AbortSignal): Promise<Buffer> {
  const zip = extname(release.url) === ".zip";
  // Читается только закреплённый файл из уже проверенного архива. Распаковки дерева нет.
  const child = spawn(zip ? "/usr/bin/unzip" : "/usr/bin/tar",
    zip ? ["-p", archive, release.member] : ["-xOf", archive, release.member],
    { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, cwd: "/", detached: true, stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = () => { if (child.pid !== undefined) killProcess(-child.pid); };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_PACKAGE) stop();
      else chunks.push(chunk);
    });
    child.once("error", reject);
    child.once("close", code => {
      signal.removeEventListener("abort", stop);
      if (code !== 0 || signal.aborted || size > MAX_PACKAGE) reject(new Error("Программа не извлечена"));
      else resolve(Buffer.concat(chunks, size));
    });
  });
}

export type InstallAnswer =
  | { ok: true; version: string }
  | { ok: false; code: "unsupported" | "not_installed" | "failed"; detail: string };
type InstallDeps = { platform?: NodeJS.Platform; arch?: string; download?: typeof download; extract?: typeof extract };

export async function installTool(root: string, release: ToolRelease, approved: boolean, signal: AbortSignal, deps: InstallDeps = {}): Promise<InstallAnswer> {
  if (!supported(deps.platform, deps.arch)) return { ok: false, code: "unsupported", detail: "Поддерживается macOS arm64" };
  if (await verifiedTool(root, release)) return { ok: true, version: release.version };
  if (!approved) return { ok: false, code: "not_installed", detail: "Требуется согласие на загрузку" };
  let directory: string | undefined;
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    bounded.throwIfAborted();
    const bytes = await (deps.download ?? download)(release.url, bounded);
    if (hash(bytes) !== release.archiveSha) return { ok: false, code: "failed", detail: "Сумма архива не совпала" };
    await mkdir(root, { mode: 0o700, recursive: true });
    directory = await graphScratch(root, ".install");
    const archive = join(directory, "archive");
    await writeFile(archive, bytes, { mode: 0o600, flag: "wx" });
    const binary = await (deps.extract ?? extract)(archive, release, bounded);
    bounded.throwIfAborted();
    if (hash(binary) !== release.binarySha) return { ok: false, code: "failed", detail: "Сумма программы не совпала" };
    const candidate = join(directory, "tool");
    await writeFile(candidate, binary, { mode: 0o600, flag: "wx" });
    await chmod(candidate, 0o500);
    const bin = join(root, "bin");
    await mkdir(bin, { mode: 0o700, recursive: true });
    if (!(await lstat(bin)).isDirectory()) throw new Error("Каталог программ недоступен");
    bounded.throwIfAborted();
    await rename(candidate, toolPath(root, release.id));
    return { ok: true, version: release.version };
  } catch {
    return { ok: false, code: "failed", detail: "Установка построителя прервана" };
  } finally { if (directory !== undefined) await rm(directory, { recursive: true, force: true }); }
}
