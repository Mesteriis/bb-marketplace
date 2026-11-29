import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

/**
 * The SMB stands of task 11 (S29): Samba in Docker on 127.0.0.1 (compose.yml). Throwaway password of the run only; the
 * containers, the image built for the run and the network are removed by `down()`.
 */
const COMPOSE = fileURLToPath(new URL("./compose.yml", import.meta.url));
const PROJECT = "commander-s29-stand";

export interface SmbStand {
  share: string;
  username: string;
  password: string;
  /** Host ports of the Samba variants. */
  /** A non-loopback IPv4 address of this machine (the DFS link points at it so a test can listen there), or null. */
  dfsTarget: string | null;
  ports: { main: number; enc: number; plain: number; smb21: number; smb1: number };
  down(): Promise<void>;
}

function compose(args: string[], env: Record<string, string>): string {
  return execFileSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE, ...args], {
    env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

export async function upSmbStand(): Promise<SmbStand> {
  const ports = { main: await freePort(), enc: await freePort(), plain: await freePort(), smb21: await freePort(), smb1: await freePort() };
  const password = randomBytes(12).toString("hex");
  const dfsTarget = Object.values(networkInterfaces()).flat().find((nic) => nic && nic.family === "IPv4" && !nic.internal)?.address ?? null;
  const env = {
    S29_STAND_PASS: password, S29_STAND_MAIN: String(ports.main), S29_STAND_ENC: String(ports.enc),
    S29_STAND_PLAIN: String(ports.plain), S29_STAND_SMB21: String(ports.smb21), S29_STAND_SMB1: String(ports.smb1), ...(dfsTarget ? { S29_STAND_DFS: dfsTarget } : {}),
  };
  const down = async () => {
    try { compose(["down", "-v", "--rmi", "local", "--remove-orphans"], env); } catch { /* already gone */ }
  };
  try {
    compose(["up", "-d", "--build", "--quiet-pull"], env);
    for (let attempt = 0; attempt < 120; attempt++) {
      const ready = await Promise.all(Object.values(ports).map(accepts));
      if (ready.every(Boolean)) break;
      if (attempt === 119) throw new Error("Samba did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    // The port accepts before smbd has finished starting: give it a moment.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } catch (error) {
    await down();
    throw error;
  }
  return { share: "data", username: "stand", password, dfsTarget, ports, down };
}
