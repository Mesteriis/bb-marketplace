import { execFile, spawn } from "node:child_process";
import { dirname } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export class Repository {
  private readonly options: { env: NodeJS.ProcessEnv; signal: AbortSignal };
  private readonly baseArgs: string[];

  constructor(path: string, private readonly signal: AbortSignal) {
    this.options = {
      signal,
      env: {
        PATH: process.env.PATH,
        GIT_CEILING_DIRECTORIES: dirname(path),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_ALLOW_PROTOCOL: "",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        LC_ALL: "C",
      },
    };
    this.baseArgs = [
      "-C", path, "--no-pager", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
    ];
  }

  async run(...args: string[]): Promise<Buffer> {
    const { stdout } = await exec("git", [...this.baseArgs, ...args], {
      ...this.options, encoding: "buffer", maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  }

  async readBlob(oid: string, size: string, offset: bigint, length: number): Promise<Uint8Array> {
    const child = spawn("git", [...this.baseArgs, "cat-file", "-Z", "--batch"], {
      ...this.options, stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    // A failed spawn or closed pipe is reported by the exit code and short read.
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(oid + "\0");

    const expectedHeader = Buffer.from(oid + " blob " + size + "\0");
    const header = Buffer.alloc(expectedHeader.length);
    const bytes = new Uint8Array(length);
    let headerBytes = 0;
    let position = 0n;
    let received = 0;
    try {
      for await (const buffer of child.stdout) {
        let chunk: Buffer = buffer;
        if (headerBytes < header.length) {
          const copied = chunk.copy(header, headerBytes);
          headerBytes += copied;
          chunk = chunk.subarray(copied);
          if (headerBytes < header.length) continue;
          if (!header.equals(expectedHeader)) throw new Error("Unexpected Git blob header");
        }
        const end = position + BigInt(chunk.length);
        if (end > offset) {
          const start = offset > position ? Number(offset - position) : 0;
          const part = chunk.subarray(start, start + length - received);
          bytes.set(part, received);
          received += part.length;
          if (received === length) {
            this.signal.throwIfAborted();
            return bytes;
          }
        }
        position = end;
      }
      throw new Error("Git returned an incomplete blob");
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  }
}
