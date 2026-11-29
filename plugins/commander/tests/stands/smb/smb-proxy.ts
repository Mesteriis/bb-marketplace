import net from "node:net";

/**
 * A TCP proxy in front of a Samba of the stand that reads the SMB framing (4-byte NetBIOS header, then an SMB1/SMB2 header)
 * both ways. It exists for what Samba itself cannot do: Samba signs every response, even with `server signing = disabled`,
 * so a response without a signature needs something in between; and a lost answer or a cut connection at a chosen moment.
 * Test code only; it reads no payload beyond the headers.
 */
export const SMB2 = { NEGOTIATE: 0, SESSION_SETUP: 1, TREE_CONNECT: 3, CREATE: 5, IOCTL: 11, WRITE: 9, QUERY_DIRECTORY: 14, SET_INFO: 17 } as const;
const FLAG_SIGNED = 0x8;
const SETUP_COMMANDS: number[] = [0, 1, 3, 2]; // NEGOTIATE, SESSION_SETUP, TREE_CONNECT, LOGOFF

export interface SmbProxyOptions {
  target: number;
  /** "all": every signed response loses its signature; "after-session": only responses after the session is set up; "late": only responses to file operations (not negotiate, session, tree connect, logoff). */
  stripSignatures?: "all" | "after-session" | "late";
  /** Keep the "signed" flag but spoil the signature bytes of every signed response after the session is set up. */
  corruptSignatures?: boolean;
}

export interface SmbProxy {
  port: number;
  /** TCP connections accepted from clients. */
  connections(): number;
  /** SMB2 commands the client has sent, in order; "smb1" for an SMB1 header. */
  clientCommands(): (number | "smb1")[];
  /** Forged answers sent. */
  forged(): number;
  /** Responses that left the proxy with their signature removed. */
  stripped(): number;
  /** Swallow the server's answer to the next client message with this command and cut the connection. */
  loseAnswerOf(command: number): void;
  /**
   * Answer the next client message with this command (plain SMB2) with a fabricated, unsigned ERROR response of this status
   * instead of the server's real answer. What an active attacker on an unprotected link can do.
   */
  forgeAnswerOf(command: number, status: number): void;
  /**
   * The same for the first encrypted client message after the session is set up (the command cannot be read: in an encrypted
   * session it is the tree connect); the forged answer is plain, as an attacker without the keys can only make it.
   */
  forgeNextEncrypted(status: number): void;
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
  let forgedCount = 0;
  const commands: (number | "smb1")[] = [];
  let sessionSetUp = false;
  let loseCommand: number | null = null;
  let swallowNext = false;
  let forgePlain: { command: number; status: number } | null = null;
  let forgeEnc: number | null = null;
  let pendingForge: { status: number; command: number; messageId: bigint; treeId: number; sessionId: bigint } | null = null;
  let lastMessageId = -1n;
  let lastTreeId = 0;
  let lastSessionId = 0n;
  let treeSeen = false;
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
        if (message.length >= 8 && message.readUInt32BE(4) === 0xfd534d42 && sessionSetUp && forgeEnc !== null) {
          pendingForge = { status: forgeEnc, command: SMB2.TREE_CONNECT, messageId: lastMessageId + 1n, treeId: lastTreeId, sessionId: lastSessionId };
          forgeEnc = null;
        }
        for (const offset of smb2Headers(message)) {
          const command = message.readUInt16LE(offset + 12);
          commands.push(command);
          const messageId = message.readBigUInt64LE(offset + 24);
          if (messageId > lastMessageId) lastMessageId = messageId;
          if (forgePlain !== null && forgePlain.command === command) {
            pendingForge = { status: forgePlain.status, command, messageId, treeId: message.readUInt32LE(offset + 36), sessionId: message.readBigUInt64LE(offset + 40) };
            forgePlain = null;
          }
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
        if (pendingForge !== null) {
          const forged = Buffer.alloc(4 + 64 + 9);
          forged.writeUIntBE(64 + 9, 1, 3);
          forged.writeUInt32BE(0xfe534d42, 4);
          forged.writeUInt16LE(64, 8);
          forged.writeUInt16LE(1, 10);
          forged.writeUInt32LE(pendingForge.status, 12);
          forged.writeUInt16LE(pendingForge.command, 16);
          forged.writeUInt16LE(1, 18);
          forged.writeUInt32LE(0x1, 20);
          forged.writeBigUInt64LE(pendingForge.messageId, 28);
          forged.writeUInt32LE(pendingForge.treeId, 40);
          forged.writeBigUInt64LE(pendingForge.sessionId, 44);
          forged.writeUInt16LE(9, 68);
          pendingForge = null;
          forgedCount++;
          client.write(forged);
          continue;
        }
        if (swallowNext) {
          swallowNext = false;
          for (const socket of [...sockets]) socket.destroy();
          return;
        }
        for (const offset of smb2Headers(message)) {
          const command = message.readUInt16LE(offset + 12);
          const flags = message.readUInt32LE(offset + 16);
          const strip = options.stripSignatures === "all"
            || (options.stripSignatures === "after-session" && sessionSetUp && command !== SMB2.SESSION_SETUP)
            || (options.stripSignatures === "late" && sessionSetUp && !SETUP_COMMANDS.includes(command));
          if (options.corruptSignatures && (flags & FLAG_SIGNED) !== 0 && sessionSetUp && command !== SMB2.SESSION_SETUP) {
            message[offset + 48] = (message[offset + 48] as number) ^ 0xff;
            strippedCount++;
          }
          if ((flags & FLAG_SIGNED) !== 0 && strip) {
            message.writeUInt32LE(flags & ~FLAG_SIGNED, offset + 16);
            message.fill(0, offset + 48, offset + 64);
            strippedCount++;
          }
          if (command === SMB2.SESSION_SETUP && message.readUInt32LE(offset + 8) === 0) { sessionSetUp = true; lastSessionId = message.readBigUInt64LE(offset + 40); }
          if (command === SMB2.TREE_CONNECT && message.readUInt32LE(offset + 8) === 0) { treeSeen = true; lastTreeId = message.readUInt32LE(offset + 36); }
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
    forged: () => forgedCount,
    loseAnswerOf: (command) => { loseCommand = command; },
    forgeAnswerOf: (command, status) => { forgePlain = { command, status }; },
    forgeNextEncrypted: (status) => { forgeEnc = status; },
    cut: () => { for (const socket of [...sockets]) socket.destroy(); },
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}
