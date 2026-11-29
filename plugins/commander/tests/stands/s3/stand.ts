import { CreateBucketCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { makeSelfSigned } from "../../../src/adapters/bb/testing/self-signed.ts";

/**
 * The S3 stands of task 9: MinIO and Garage in Docker on 127.0.0.1 (compose.yml), each behind a TLS-terminating proxy in
 * this process with a self-signed certificate, so the provider is tested the way it runs: HTTPS with a pinned
 * fingerprint. Throwaway keys of the run only; everything is removed by `down()`.
 */
const COMPOSE = fileURLToPath(new URL("./compose.yml", import.meta.url));
const PROJECT = "commander-s3-stand";

export interface StandServer {
  name: "minio" | "garage";
  /** The TLS proxy the provider connects to. */
  port: number;
  plainPort: number;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  pin: string;
  certPem: string;
  /** A client on the plain port, for fixtures the provider must not create (keys MinIO refuses, Garage stores). */
  admin: S3Client;
}

export interface Stand { minio: StandServer; garage: StandServer; down(): Promise<void> }

function docker(args: string[], env: Record<string, string>): string {
  return execFileSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE, ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function proxy(targetPort: number): Promise<{ port: number; pin: string; certPem: string; close(): Promise<void> }> {
  const identity = makeSelfSigned("s3.stand.invalid");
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

/** A free port on 127.0.0.1 (other stands of this machine hold fixed ones). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); });
  });
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not become ready`);
}

export async function upStand(): Promise<Stand> {
  const [minioPort, garagePort] = [await freePort(), await freePort()];
  const secrets = { S3_STAND_MINIO_PORT: String(minioPort), S3_STAND_GARAGE_PORT: String(garagePort), S3_STAND_MINIO_PASS: randomBytes(12).toString("hex"), S3_STAND_GARAGE_RPC: randomBytes(32).toString("hex"), S3_STAND_GARAGE_ADMIN: randomBytes(16).toString("hex") };
  const proxies: { close(): Promise<void> }[] = [];
  try {
    docker(["up", "-d", "--quiet-pull"], secrets);
    // Garage: one node, a layout, a bucket and a key (its CLI runs inside the container).
    const garage = (...args: string[]) => docker(["exec", "-T", "garage", "/garage", ...args], secrets);
    await waitFor(async () => /127\.0\.0\.1:3901/.test(garage("status")), "Garage");
    const nodeId = /^([0-9a-f]{16})\s+.*127\.0\.0\.1:3901/m.exec(garage("status"))?.[1];
    if (!nodeId) throw new Error("Garage node id not found");
    garage("layout", "assign", "-z", "dc1", "-c", "1G", nodeId);
    garage("layout", "apply", "--version", "1");
    await waitFor(async () => { garage("bucket", "create", "standb"); return true; }, "Garage layout");
    const created = garage("key", "create", "standkey");
    const keyId = /Key ID:\s+(\S+)/.exec(created)?.[1];
    const secret = /Secret key:\s+(\S+)/.exec(created)?.[1];
    if (!keyId || !secret) throw new Error("Garage key not created");
    garage("bucket", "allow", "--read", "--write", "--owner", "standb", "--key", "standkey");
    const adminOf = (port: number, region: string, accessKeyId: string, secretAccessKey: string) => new S3Client({
      endpoint: `http://127.0.0.1:${port}`, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
    const minioAdmin = adminOf(minioPort, "us-east-1", "standadmin", secrets.S3_STAND_MINIO_PASS);
    await waitFor(async () => { await minioAdmin.send(new CreateBucketCommand({ Bucket: "standb" })); return true; }, "MinIO");
    const garageAdmin = adminOf(garagePort, "garage", keyId, secret);
    await waitFor(async () => { await garageAdmin.send(new PutObjectCommand({ Bucket: "standb", Key: ".ready", Body: "" })); return true; }, "Garage bucket");
    const [minioProxy, garageProxy] = await Promise.all([proxy(minioPort), proxy(garagePort)]);
    proxies.push(minioProxy, garageProxy);
    return {
      minio: { name: "minio", port: minioProxy.port, plainPort: minioPort, bucket: "standb", region: "us-east-1", accessKeyId: "standadmin", secretAccessKey: secrets.S3_STAND_MINIO_PASS, pin: minioProxy.pin, certPem: minioProxy.certPem, admin: minioAdmin },
      garage: { name: "garage", port: garageProxy.port, plainPort: garagePort, bucket: "standb", region: "garage", accessKeyId: keyId, secretAccessKey: secret, pin: garageProxy.pin, certPem: garageProxy.certPem, admin: garageAdmin },
      async down() {
        await Promise.all(proxies.map((item) => item.close()));
        down(secrets);
      },
    };
  } catch (error) {
    await Promise.all(proxies.map((item) => item.close()));
    down(secrets);
    throw error;
  }
}

function down(secrets: Record<string, string>) {
  // Containers, their anonymous volumes and the compose network; the Garage image is pulled for the run and removed,
  // the MinIO image is the local one of the S23 audit (its registries are unreachable) and stays.
  try { docker(["down", "--volumes", "--remove-orphans", "--timeout", "2"], secrets); } catch { /* already gone */ }
  try { execFileSync("docker", ["rmi", "dxflrs/garage@sha256:4c9b34c113e61358466e83fd6e7d66e6d18657ede14b776eb78a93ee8da7cf6a"], { stdio: "ignore" }); } catch { /* in use or absent */ }
}
