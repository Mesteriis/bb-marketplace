export interface CheckDigest {
  tool: string | null;
  unit: "tests" | "packages" | "checks" | "problems" | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  warnings: number | null;
  failures: { name: string; text: string }[];
  more: string[];
  testFailures?: string[];
  comparisonVersion?: 2;
  comparisonRepeated?: true;
  hidden: number;
  lines: number;
}
export function digestOf(command: string, ended: { exitCode: number | null; timedOut: boolean }, output: string): CheckDigest;
export function renderDigest(command: string, ended: { exitCode: number | null; timedOut: boolean; durationMs: number }, digest: CheckDigest, tail: string, logPath?: string): string;
export function createOutputKeeper(limitBytes?: number): { push(chunk: Uint8Array): void; text(): string; dropped(): number };
export function testWorkers(cores: number): string;
