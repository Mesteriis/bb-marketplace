import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { once } from "node:events";

/**
 * A deterministic stand fixture (S26): `mib` MiB made of 32-byte blocks, block j = SHA-256("commander-s26:" + j).
 * The file has a fixed SHA-256 that is written down below as a literal, so a transfer can be checked against it
 * without reading the source again. (scripts/gen-fixtures.mjs makes random data and has no fixed digest.)
 */
export const STREAM_FIXTURE_SHA256: Readonly<Record<number, string>> = {
  1: "c8922f26ab048ab87a2e79511a25103d914cd9b6f3270c67a127ee6df16e5236",
  64: "7c232225f429c63e32465fd1473e7a6c48e8d0e6006b0a5dce6250ba9f33802a",
  // S31: 1 GiB; computed with python3 hashlib over the same recipe (tests/stands/heavy.ts uses it on the provider stands).
  1024: "adb6bb991f29cbc9e9257ce8e574a2534bcb36a13cddd19c835efccf2a107c92",
};

const BLOCKS_PER_MIB = 32768;
const BLOCKS_PER_CHUNK = 4096;

/** The stream in chunks of 128 KiB. */
export function* streamFixtureBlocks(mib: number): Generator<Buffer> {
  const total = mib * BLOCKS_PER_MIB;
  for (let first = 0; first < total; first += BLOCKS_PER_CHUNK) {
    const chunk = Buffer.allocUnsafe(Math.min(BLOCKS_PER_CHUNK, total - first) * 32);
    for (let offset = 0; offset * 32 < chunk.length; offset++) {
      createHash("sha256").update(`commander-s26:${first + offset}`).digest().copy(chunk, offset * 32);
    }
    yield chunk;
  }
}

export async function writeStreamFixture(path: string, mib: number): Promise<void> {
  const out = createWriteStream(path, { flags: "wx", mode: 0o600 });
  for (const chunk of streamFixtureBlocks(mib)) {
    if (!out.write(chunk)) await once(out, "drain");
  }
  out.end();
  await once(out, "finish");
}
