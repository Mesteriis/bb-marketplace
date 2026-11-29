import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { fingerprintOf } from "../../../src/adapters/bb/testing/fake-tls-server.ts";

/**
 * The FTP/FTPS stands of task 12 (S30): vsftpd 3.0.3 in Docker on 127.0.0.1 (compose.yml). Every container has a certificate
 * of its own, read out of it after the start, so the provider is tested the way it runs: FTPS with a pinned leaf. Throwaway
 * password of the run only; everything is removed by `down()`.
 */
const COMPOSE = fileURLToPath(new URL("./compose.yml", import.meta.url));
const PROJECT = "commander-s30-stand";
const IMAGE = "commander-s30-vsftpd:stand";

export type StandName = "explicit" | "implicit" | "plain" | "nomdtm" | "foreign";
export interface StandServer {
  name: StandName;
  port: number;
  /** The leaf the server presents (TLS stands only). */
  certPem: string | null;
  pin: string | null;
}
export interface Stand {
  servers: Record<StandName, StandServer>;
  username: string;
  password: string;
  /** How many `USER` commands the server has logged: a client that rejected the certificate leaves it at 0. */
  userCommands(name: StandName): number;
  /** The files of the server's data directory, read from inside the container. */
  files(name: StandName): string[];
  /** Stops the next services' connection (the container), for a server that disappears. */
  down(): Promise<void>;
}

function compose(args: string[], env: Record<string, string>): string {
  return execFileSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE, ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** A control port and a passive range of eight ports, all free; the same numbers inside the container and outside. */
async function pickPorts(taken: Set<number>): Promise<{ port: number; min: number; max: number }> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const base = 30_000 + Math.floor(Math.random() * 2000) * 16;
    const ports = Array.from({ length: 9 }, (_, index) => base + index);
    if (ports.some((port) => taken.has(port))) continue;
    if ((await Promise.all(ports.map(portFree))).every(Boolean)) {
      ports.forEach((port) => taken.add(port));
      return { port: base, min: base + 1, max: base + 8 };
    }
  }
  throw new Error("no free port range for the stand");
}

async function greeting(port: number, implicit: boolean): Promise<boolean> {
  // Docker's port proxy accepts a connection and closes it again while the container is not listening yet: a close without
  // the greeting is "not ready". The probe leaves politely (QUIT): vsftpd 3.0.3 has been seen to die when dropped under.
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let ok = false;
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("close", () => resolve(ok));
    socket.on("error", () => undefined);
    if (implicit) {
      // an implicit-TLS server speaks only after the handshake: staying connected for a moment is the sign it is listening
      setTimeout(() => { ok = !socket.destroyed; socket.end(); }, 500);
    } else {
      socket.once("data", (data) => { ok = data.toString().startsWith("220"); socket.end("QUIT\r\n"); });
    }
  });
}

const NAMES: StandName[] = ["explicit", "implicit", "plain", "nomdtm", "foreign"];

export async function upStand(): Promise<Stand> {
  const taken = new Set<number>();
  const env: Record<string, string> = { FTP_STAND_PASS: randomBytes(12).toString("hex") };
  const ports = {} as Record<StandName, number>;
  for (const name of NAMES) {
    const picked = await pickPorts(taken);
    const prefix = name.toUpperCase();
    env[`${prefix}_PORT`] = String(picked.port);
    env[`${prefix}_PASV_MIN`] = String(picked.min);
    env[`${prefix}_PASV_MAX`] = String(picked.max);
    ports[name] = picked.port;
  }
  try {
    compose(["build", "--quiet"], env);
    compose(["up", "-d"], env);
    for (const name of NAMES) {
      let ready = false;
      for (let attempt = 0; attempt < 40 && !ready; attempt++) {
        ready = await greeting(ports[name], name === "implicit");
        if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!ready) throw new Error(`vsftpd ${name} did not become ready`);
    }
    const certOf = (name: StandName) => compose(["exec", "-T", name, "cat", "/etc/ssl/stand.pem"], env);
    const servers = {} as Record<StandName, StandServer>;
    for (const name of NAMES) {
      const tls = name !== "plain" && name !== "foreign";
      const certPem = tls ? certOf(name) : null;
      servers[name] = { name, port: ports[name], certPem, pin: certPem === null ? null : fingerprintOf(certPem) };
    }
    return {
      servers, username: "stand", password: env.FTP_STAND_PASS,
      userCommands: (name) => Number(compose(["exec", "-T", name, "sh", "-c", "grep -c '\"USER' /var/log/vsftpd.log || true"], env).trim() || "0"),
      files: (name) => compose(["exec", "-T", name, "sh", "-c", "cd /home/stand/data && find . -mindepth 1 | sort"], env).split("\n").filter(Boolean),
      async down() { down(env); },
    };
  } catch (error) {
    down(env);
    throw error;
  }
}

function down(env: Record<string, string>) {
  // Containers, their anonymous volumes and the compose network; the image built for the run. The Debian base is a local
  // image the machine already had (by its digest); it is not ours to remove.
  try { compose(["down", "--volumes", "--remove-orphans", "--timeout", "2"], env); } catch { /* already gone */ }
  try { execFileSync("docker", ["rmi", IMAGE], { stdio: "ignore" }); } catch { /* absent */ }
}
