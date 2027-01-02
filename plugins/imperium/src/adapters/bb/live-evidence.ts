import { createHash } from "node:crypto";
import { MAX_LIVE_SHOT_BYTES } from "../../core/domain/live.ts";
import type { LiveEvidencePort } from "../../core/ports/live.ts";
import { beginLiveSession, markLiveAction, markLiveReady, saveLiveShot, type StoredLiveShot } from "../../core/storage/live-store.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_BASE64_LIMIT = Math.ceil(MAX_LIVE_SHOT_BYTES / 3) * 4;

function validPng(bytes: Buffer, sha256: string): boolean {
  return bytes.length <= MAX_LIVE_SHOT_BYTES && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    && createHash("sha256").update(bytes).digest("hex") === sha256;
}

export function validLiveShot({ sha256, png }: StoredLiveShot): boolean {
  if (png.length > PNG_BASE64_LIMIT) return false;
  const bytes = Buffer.from(png, "base64");
  return bytes.toString("base64") === png && validPng(bytes, sha256);
}

export function createLiveEvidence(uow: UnitOfWork): LiveEvidencePort {
  return {
    begin(at, session) {
      const result = uow.run(tx => beginLiveSession(tx, at, session, Date.now()), { immediate: true });
      return result.ok && result.value;
    },
    ready(at, session) {
      const result = uow.run(tx => markLiveReady(tx, at, session), { immediate: true });
      return result.ok && result.value;
    },
    act(at, session, kind) {
      const result = uow.run(tx => markLiveAction(tx, at, session, kind, Date.now()), { immediate: true });
      return result.ok && result.value;
    },
    shot(at, session, shot) {
      if (shot.attemptId !== at.attemptId || shot.png.length > MAX_LIVE_SHOT_BYTES) return false;
      const bytes = Buffer.from(shot.png);
      if (!validPng(bytes, shot.sha256)) return false;
      const encoded = { ...shot, png: bytes.toString("base64"), bytes: bytes.length };
      const result = uow.run(tx => saveLiveShot(tx, at, session, encoded), { immediate: true });
      return result.ok && result.value;
    },
  };
}
