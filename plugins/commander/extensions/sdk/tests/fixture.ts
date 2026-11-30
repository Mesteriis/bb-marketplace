import { connect } from "node:tls";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { fstatSync, writeSync } from "node:fs";
import { defineExtension, type Entry } from "@makosh/commander-extension-sdk";

if (process.argv.includes("--live-test-timer")) setInterval(() => {}, 60_000);
const initialProtocol = (() => {
  try { return fstatSync(3); } catch { return undefined; }
})();
const contents = { "one.txt": "abcdef", "two.txt": "uvwxyz" };
function entry(name: string): Entry {
  return { name: { t: name }, kind: "file", size: "6", mtimeNs: null, mtimePrecision: "unknown",
    mode: null, linkTarget: null, hidden: false };
}

defineExtension({
  viewers: {
    quiet: { async open() { return { blocks: [] }; } },
    demo: {
      async open(file) {
        console.log("fixture open " + file.name);
        process.stdout.write("fixture stdout " + file.name + "\n");
        if (file.name === "raw") writeSync(1, "fixture raw stdout\n");
        if (file.name === "fd-inheritance") {
          let current;
          try {
            current = fstatSync(3);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EBADF") throw error;
          }
          const stillOriginal = current?.dev === initialProtocol?.dev && current?.ino === initialProtocol?.ino;
          console.log(stillOriginal ? "protocol remains on fd 3" : "protocol moved off fd 3");
          const child = spawnSync("/bin/sh", ["-c", "if ( : >&3 ) 2>/dev/null; then echo protocol-inherited; else echo fd-not-inherited; fi"], { stdio: "inherit" });
          if (child.status !== 0) throw new Error("fixture fd probe failed");
        }
        if (file.name === "child") {
          const child = spawnSync(process.execPath, ["-e", "console.log('fixture child stdout')"], { stdio: "inherit" });
          if (child.status !== 0) throw new Error("fixture child failed");
        }
        if (file.name === "finish") {
          file.signal.addEventListener("abort", () => console.log("fixture spurious abort"), { once: true });
        }
        if (file.name === "lines") return {
          total: 2, totalLines: 3,
          blocks: [{ kind: "text", title: "Source", firstLine: 1, lines: ["one", "two"] }],
          async window() { return [{ kind: "text", title: "Source", firstLine: 3, lines: ["three"] }]; },
        };
        if (file.name === "broken") throw new Error("private fixture error");
        if (file.name === "wait") {
          console.log("fixture waiting");
          await new Promise<void>((resolve) => file.signal.addEventListener("abort", () => {
            console.log("fixture aborted");
            resolve();
          }, { once: true }));
        }
        const block = async (offset: number, handle: typeof file) => ({
          kind: "message" as const, tone: "info" as const, text: Buffer.from(await handle.read(offset, 2)).toString(),
        });
        return {
          total: 2,
          blocks: [await block(1, file)],
          async window(from, count, handle) {
            return from === 0 && count === 2 ? [await block(1, handle), await block(3, handle)] : [await block(3, handle)];
          },
        };
      },
    },
  },
  providers: {
    demo: {
      async probe({ provider }) {
        if (typeof provider.config.tlsPort === "number") {
          const socket = connect({ host: "127.0.0.1", port: provider.config.tlsPort, rejectUnauthorized: false });
          try {
            await once(socket, "secureConnect");
            await provider.confirmTls(socket);
          } finally { socket.destroy(); }
        }
        const fault = provider.config.fault;
        if (fault) process.stderr.write("OLD-PREFIX" + "x".repeat(4100) + " fixture fault " + fault + "\n");
        if (fault === "probe") return { capabilities: { read: "no" } };
        if (provider.config.useSecret) {
          const value = await provider.secret();
          if (value[0] !== 42) throw new Error("Incorrect fixture secret");
        }
        return { capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } };
      },
      async list({ provider, cursor, limit }) {
        if (provider.config.fault === "list") return { entries: [entry("wrong.txt")], cursor: null };
        if (provider.config.fault === "cursor") {
          return { entries: [entry(cursor === null ? "one.txt" : "two.txt")], cursor: "repeat" };
        }
        const names = Object.keys(contents);
        const start = Number(cursor ?? 0);
        const end = start + limit;
        return { entries: names.slice(start, end).map(entry), cursor: end < names.length ? String(end) : null };
      },
      async stat({ provider, path }) {
        const name = path.segments.at(-1);
        if (provider.config.fault === "stat") return { entry: entry("wrong.txt") };
        if (provider.config.fault === "missing" && name && "t" in name && name.t === "missing") {
          return { entry: entry("missing") };
        }
        return { entry: name && "t" in name && Object.hasOwn(contents, name.t) ? entry(name.t) : null };
      },
      async read({ path, offset, length }) {
        const name = path.segments.at(-1);
        const data = name && "t" in name ? contents[name.t as keyof typeof contents] : undefined;
        return Buffer.from(data ?? "").subarray(Number(offset), Number(offset) + length);
      },
    },
  },
});
