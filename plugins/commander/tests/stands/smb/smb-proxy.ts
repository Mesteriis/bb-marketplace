import net from "node:net";

/**
 * A TCP proxy in front of a Samba of the stand that reads the SMB framing (4-byte NetBIOS header, then an SMB1/SMB2 header)
 * both ways. It exists for what Samba itself cannot do: Samba signs every response, even with `server signing = disabled`,
 * so a response without a signature needs something in between; and a lost answer or a cut connection at a chosen moment.
 * Test code only; it reads no payload beyond the headers.
 */
export const SMB2 = { NEGOTIATE: 0, SESSION_SETUP: 1, TREE_CONNECT: 3, CREATE: 5, IOCTL: 11, WRITE: 9, SET_INFO: 17 } as const;
const FLAG_SIGNED = 0x8;

export interface SmbProxyOptions {
  target: number;
  /** "all": every signed response loses its signature; "after-session": only responses after the session is set up. */
  stripSignatures?: "all" | "after-session";
}

export interface SmbProxy {
  port: number;
  /** TCP connections accepted from clients. */
  connections(): number;
  /** SMB2 commands the client has sent, in order; "smb1" for an SMB1 header. */
  clientCommands(): (number | "smb1")[];
  /** Responses that left the proxy with their signature removed. */
  stripped(): number;
  /** Swallow the server's answer to the next client message with this command and cut the connection. */
  loseAnswerOf(command: number): void;
  /** Cut every connection now. */
  cut(): void;
  close(): Promise<void>;
}

function* frames(buffer: { data: Buffer }): Generator<Buffer> {
  while (buffer.data.length >= 4) {
    const length = buffer.data.readUIntBE(1, 3);
    if (buffer.data.length < 4 + length) return;
    yield buffer.data.subarray(0, 4 + length);
    buffer.data = buffer.data.subarray(4 + length);
  }
}

function smb2Headers(message: Buffer): number[] {
  const offsets: number[] = [];
  let at = 4;
  while (at + 64 <= message.length && message.readUInt32BE(at) === 0xfe534d42) {
    offsets.push(at);
    const next = message.readUInt32LE(at + 20);
    if (next === 0) break;
    at += next;
  }
  return offsets;
}

export async function startSmbProxy(options: SmbProxyOptions): Promise<SmbProxy> {
  let accepted = 0;
  let strippedCount = 0;
  const commands: (number | "smb1")[] = [];
  let sessionSetUp = false;
  let loseCommand: number | null = null;
  let swallowNext = false;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    accepted++;
    const upstream = net.connect(options.target, "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => socket.destroy());
    }
    const fromClient = { data: Buffer.alloc(0) };
    const fromServer = { data: Buffer.alloc(0) };
    client.on("data", (chunk) => {
      fromClient.data = Buffer.concat([fromClient.data, chunk]);
      for (const message of frames(fromClient)) {
        if (message.length >= 8 && message.readUInt32BE(4) === 0xff534d42) commands.push("smb1");
        let lose = false;
        for (const offset of smb2Headers(message)) {
          const command = message.readUInt16LE(offset + 12);
          commands.push(command);
          if (loseCommand === command) lose = true;
        }
        if (lose) {
          loseCommand = null;
          swallowNext = true;
        }
        upstream.write(message);
      }
    });
    upstream.on("data", (chunk) => {
      fromServer.data = Buffer.concat([fromServer.data, chunk]);
      for (const message of frames(fromServer)) {
        if (swallowNext) {
          swallowNext = false;
          for (const socket of [...sockets]) socket.destroy();
          return;
        }
        for (const offset of smb2Headers(message)) {
          const command = message.readUInt16LE(offset + 12);
          const flags = message.readUInt32LE(offset + 16);
          const strip = options.stripSignatures === "all" || (options.stripSignatures === "after-session" && sessionSetUp && command !== SMB2.SESSION_SETUP);
          if ((flags & FLAG_SIGNED) !== 0 && strip) {
            message.writeUInt32LE(flags & ~FLAG_SIGNED, offset + 16);
            message.fill(0, offset + 48, offset + 64);
            strippedCount++;
          }
          if (command === SMB2.SESSION_SETUP && message.readUInt32LE(offset + 8) === 0) sessionSetUp = true;
        }
        client.write(message);
      }
    });
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    connections: () => accepted,
    clientCommands: () => [...commands],
    stripped: () => strippedCount,
    loseAnswerOf: (command) => { loseCommand = command; },
    cut: () => { for (const socket of [...sockets]) socket.destroy(); },
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}
