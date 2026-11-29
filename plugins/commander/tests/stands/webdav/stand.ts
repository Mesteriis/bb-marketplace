import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { makeSelfSigned } from "../../../src/adapters/bb/testing/self-signed.ts";

/**
 * The WebDAV stands of task 10: Apache mod_dav, Go x/net/webdav (hacdias/webdav) and rclone in Docker on 127.0.0.1
 * (compose.yml), each behind a TLS-terminating proxy in this process with a self-signed certificate, so the provider is tested
 * the way it runs: HTTPS with a pinned fingerprint. Throwaway password of the run only; everything is removed by `down()`.
 */
const COMPOSE = fileURLToPath(new URL("./compose.yml", import.meta.url));
const PROJECT = "commander-webdav-stand";
const IMAGES = [
  "httpd@sha256:eef26a140e2817b6d9fa9b9eba883eb79b5a40032ca988503c8f7e40f90d0959",
  "hacdias/webdav@sha256:3b70d2a3afd5bb2f8b3aadb621baa3788c2248b30da3a4698352fc96fef0de40",
  "rclone/rclone@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466",
];

export interface StandServer {
  name: "apache" | "go" | "rclone";
  /** The TLS proxy the provider connects to. */
  port: number;
  plainPort: number;
  user: string;
  password: string;
  pin: string;
  certPem: string;
}
export interface Stand { apache: StandServer; go: StandServer; rclone: StandServer; down(): Promise<void> }

function docker(args: string[], env: Record<string, string>): string {
  return execFileSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE, ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); });
  });
}

function proxy(targetPort: number): Promise<{ port: number; pin: string; certPem: string; close(): Promise<void> }> {
  const identity = makeSelfSigned("dav.stand.invalid");
  const sockets = new Set<net.Socket>();
  const server = tls.createServer({ key: identity.key, cert: identity.cert }, (client) => {
    const upstream = net.connect(targetPort, "127.0.0.1");
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.on("error", () => socket.destroy()); }
    client.pipe(upstream).pipe(client);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    port: (server.address() as net.AddressInfo).port, pin: identity.pin, certPem: identity.cert,
    close: () => new Promise<void>((done) => { for (const socket of sockets) socket.destroy(); server.close(() => done()); }),
  })));
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not become ready`);
}

export async function upStand(): Promise<Stand> {
  const [apachePort, goPort, rclonePort] = [await freePort(), await freePort(), await freePort()];
  const proxies = await Promise.all([proxy(apachePort), proxy(goPort), proxy(rclonePort)]);
  const password = randomBytes(12).toString("hex");
  const env = {
    DAV_STAND_PASS: password, DAV_STAND_APACHE_PORT: String(apachePort), DAV_STAND_GO_PORT: String(goPort), DAV_STAND_RCLONE_PORT: String(rclonePort),
    DAV_STAND_APACHE_PUBLIC: String(proxies[0].port),
  };
  try {
    docker(["up", "-d", "--quiet-pull"], env);
    const auth = "Basic " + Buffer.from(`standuser:${password}`).toString("base64");
    for (const [name, port] of [["Apache", apachePort], ["Go", goPort], ["rclone", rclonePort]] as const) {
      await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`, { method: "PROPFIND", headers: { authorization: auth, depth: "0" } })).status === 207, name);
    }
    const make = (name: StandServer["name"], index: number, plainPort: number): StandServer => ({
      name, port: proxies[index].port, plainPort, user: "standuser", password, pin: proxies[index].pin, certPem: proxies[index].certPem,
    });
    return {
      apache: make("apache", 0, apachePort), go: make("go", 1, goPort), rclone: make("rclone", 2, rclonePort),
      async down() {
        await Promise.all(proxies.map((item) => item.close()));
        down(env);
      },
    };
  } catch (error) {
    await Promise.all(proxies.map((item) => item.close()));
    down(env);
    throw error;
  }
}

function down(env: Record<string, string>) {
  // Containers, their tmpfs data and the compose network; the images pulled for the run are removed too.
  try { docker(["down", "--volumes", "--remove-orphans", "--timeout", "2"], env); } catch { /* already gone */ }
  for (const image of IMAGES) { try { execFileSync("docker", ["rmi", image], { stdio: "ignore" }); } catch { /* in use or absent */ } }
}
