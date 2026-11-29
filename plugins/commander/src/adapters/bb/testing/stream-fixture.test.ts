import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { STREAM_FIXTURE_SHA256, streamFixtureBlocks } from "./stream-fixture.ts";

// The literals come from an independent implementation (python3 hashlib over the same recipe), not from this module.
const sha256Of = (mib: number) => {
  const hash = createHash("sha256");
  for (const block of streamFixtureBlocks(mib)) hash.update(block);
  return hash.digest("hex");
};

it("1 MiB of the stream has the SHA-256 computed independently", () => {
  expect(sha256Of(1)).toBe("c8922f26ab048ab87a2e79511a25103d914cd9b6f3270c67a127ee6df16e5236");
  expect(STREAM_FIXTURE_SHA256[1]).toBe("c8922f26ab048ab87a2e79511a25103d914cd9b6f3270c67a127ee6df16e5236");
});

it("64 MiB of the stream has the SHA-256 the stand checks against", () => {
  expect(sha256Of(64)).toBe("7c232225f429c63e32465fd1473e7a6c48e8d0e6006b0a5dce6250ba9f33802a");
  expect(STREAM_FIXTURE_SHA256[64]).toBe("7c232225f429c63e32465fd1473e7a6c48e8d0e6006b0a5dce6250ba9f33802a");
}, 120_000);

// S31: the 1 GiB literal of the provider stands. Node needs minutes for 4 million hashes: only on a heavy run.
it.skipIf(process.env.COMMANDER_STAND_HEAVY !== "1")("1 GiB of the stream has the SHA-256 computed independently by python3", () => {
  expect(sha256Of(1024)).toBe("adb6bb991f29cbc9e9257ce8e574a2534bcb36a13cddd19c835efccf2a107c92");
  expect(STREAM_FIXTURE_SHA256[1024]).toBe("adb6bb991f29cbc9e9257ce8e574a2534bcb36a13cddd19c835efccf2a107c92");
}, 600_000);
