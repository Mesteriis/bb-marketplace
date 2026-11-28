import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TestCertificate { pem: string; sha256: string }

function openssl(directory: string, args: string[]) {
  execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
}

/**
 * Test-only X.509 fixtures made with the openssl binary: one self-signed certificate, and one leaf signed by a
 * throwaway CA (a certificate that must not be pinnable). Nothing is kept on disk after the call.
 */
export function makeCertificates(): { selfSigned: TestCertificate; issued: TestCertificate } {
  const directory = mkdtempSync(join(tmpdir(), "commander-certs-"));
  try {
    const subject = (cn: string) => ["-subj", "/CN=" + cn];
    const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
    openssl(directory, ["req", "-x509", ...curve, "-keyout", "a1", "-out", "a1.crt", "-days", "36500", ...subject("nas.example.test")]);
    openssl(directory, ["req", "-x509", ...curve, "-keyout", "b1", "-out", "b1.crt", "-days", "36500", ...subject("Example Test CA")]);
    openssl(directory, ["req", ...curve, "-keyout", "c1", "-out", "c1.csr", ...subject("leaf.example.test")]);
    openssl(directory, ["x509", "-req", "-in", "c1.csr", "-CA", "b1.crt", "-CAkey", "b1", "-CAcreateserial", "-out", "c1.crt", "-days", "36500"]);
    const read = (file: string): TestCertificate => {
      const pem = readFileSync(join(directory, file), "utf8");
      return { pem, sha256: createHash("sha256").update(new X509Certificate(pem).raw).digest("hex") };
    };
    return { selfSigned: read("a1.crt"), issued: read("c1.crt") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
