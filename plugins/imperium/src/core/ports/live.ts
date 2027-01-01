export interface LiveBasis {
  readonly campaignId: string;
  readonly attemptId: string;
  readonly head: string;
  readonly basis: string;
  readonly round: number;
}

export interface LiveShot {
  readonly id: string;
  readonly attemptId: string;
  readonly sha256: string;
  readonly png: Uint8Array;
}

export type LiveActionKind = "http" | "browser";

export interface LiveEvidencePort {
  begin(at: LiveBasis, session: string): boolean;
  ready(at: LiveBasis, session: string): boolean;
  act(at: LiveBasis, session: string, kind: LiveActionKind): boolean;
  shot(at: LiveBasis, session: string, shot: LiveShot): boolean;
}

export const LIVE_SHOT_BYTES = 512 * 1024;
export const LIVE_MAX_MS = 30 * 60_000;
