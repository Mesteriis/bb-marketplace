import { defineExtension, type Entry } from "@makosh/commander-extension-sdk";

const contents = { "one.txt": "abcdef", "two.txt": "uvwxyz" };
function entry(name: string): Entry {
  return { name: { t: name }, kind: "file", size: "6", mtimeNs: null, mtimePrecision: "unknown",
    mode: null, linkTarget: null, hidden: false };
}

defineExtension({
  viewers: {
    demo: {
      async open(file) {
        console.log("fixture open " + file.name);
        process.stdout.write("fixture stdout " + file.name + "\n");
        if (file.name === "finish") {
          file.signal.addEventListener("abort", () => console.log("fixture spurious abort"), { once: true });
        }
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
        if (provider.config.useSecret) {
          const value = await provider.secret();
          if (value[0] !== 42) throw new Error("Incorrect fixture secret");
        }
        return { capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } };
      },
      async list({ cursor, limit }) {
        const names = Object.keys(contents);
        const start = Number(cursor ?? 0);
        const end = start + limit;
        return { entries: names.slice(start, end).map(entry), cursor: end < names.length ? String(end) : null };
      },
      async stat({ path }) {
        const name = path.segments.at(-1);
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
