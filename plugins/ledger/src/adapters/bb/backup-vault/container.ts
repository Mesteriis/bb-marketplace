import { createCipheriv, createDecipheriv, randomBytes, type KeyObject } from "node:crypto";
import { BackupVaultError } from "./errors.ts";

// V1: magic (4), version (1), nonce (12), ciphertext, authentication tag (16).
const VERSION = Buffer.from([0x4c, 0x42, 0x4b, 0x50, 1]);
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = VERSION.length + NONCE_BYTES;
export const CONTAINER_OVERHEAD = HEADER_BYTES + TAG_BYTES;

function associatedData(header: Buffer, snapshotId: string): Buffer {
  return Buffer.concat([header, Buffer.from(snapshotId, "ascii")]);
}

export function seal(snapshot: Buffer, key: KeyObject, snapshotId: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const header = Buffer.concat([VERSION, nonce], HEADER_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(header, snapshotId));
  return Buffer.concat([header, cipher.update(snapshot), cipher.final(), cipher.getAuthTag()]);
}

export function unseal(container: Buffer, key: KeyObject, snapshotId: string): Buffer {
  if (container.length < CONTAINER_OVERHEAD || !container.subarray(0, VERSION.length).equals(VERSION)) {
    throw new BackupVaultError("format", "Unsupported or truncated backup container");
  }
  const header = container.subarray(0, HEADER_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(VERSION.length), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(associatedData(header, snapshotId));
  decipher.setAuthTag(container.subarray(-TAG_BYTES));
  const pending = decipher.update(container.subarray(HEADER_BYTES, -TAG_BYTES));
  try {
    decipher.final();
    return pending;
  } catch {
    pending.fill(0);
    throw new BackupVaultError("authentication", "Backup authentication failed");
  }
}
