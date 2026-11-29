import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprintOf } from "./fake-tls-server.ts";

/** A throwaway self-signed certificate for 127.0.0.1 made with the openssl binary; nothing stays on disk. */
export function makeSelfSigned(commonName: string): { key: string; cert: string; pin: string } {
  const directory = mkdtempSync(join(tmpdir(), "commander-self-signed-"));
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
      "-subj", `/CN=${commonName}`, "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", join(directory, "k.pem"), "-out", join(directory, "c.pem"),
    ], { stdio: "ignore" });
    const cert = readFileSync(join(directory, "c.pem"), "utf8");
    return { key: readFileSync(join(directory, "k.pem"), "utf8"), cert, pin: fingerprintOf(cert) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
