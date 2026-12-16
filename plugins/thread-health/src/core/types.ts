export const SIGN_IDS = ["heavy-history", "stream-drops", "context-limit", "slow-start"] as const;
export type SignId = (typeof SIGN_IDS)[number];
export type Severity = "ok" | "warn" | "critical" | "unknown";
export interface Sign {
  id: SignId;
  severity: Severity;
  value: number | null;
  warnAt: number;
  criticalAt: number | null;
  text: string;
}
export interface AttachmentBucket {
  count: number;
  bytes: number;
}
export interface AttachmentWeight {
  totalBytes: number;
  audio: AttachmentBucket;
  image: AttachmentBucket;
  other: AttachmentBucket;
}
export interface TurnStat {
  status: "completed" | "failed" | "interrupted" | "running";
  streamDrops: number;
  firstItemDelayMs: number | null;
}
export interface ContextUsage {
  usedTokens: number;
  windowTokens: number;
  turnsSinceCompaction: number | null;
}
export interface ThreadSnapshot {
  attachments: AttachmentWeight | null;
  turns: TurnStat[];
  context: ContextUsage | null;
}
export interface Diagnosis {
  status: "healthy" | "attention" | "overloaded";
  signs: Sign[];
  showBanner: boolean;
}
export interface ThreadEventLite {
  seq: number;
  type: string;
  createdAt: number;
  turnStatus?: "completed" | "failed" | "interrupted";
  errorCategory?: string;
  usedTokens?: number;
  windowTokens?: number;
}
