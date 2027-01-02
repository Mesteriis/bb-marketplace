import { createHash, randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { z } from "zod";

export const HostProgram = z.strictObject({ text: z.string().min(1).max(128 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/u) });
export type HostProgram = z.infer<typeof HostProgram>;
export const programHash = (text: string): string => createHash("sha256").update(text).digest("hex");

export async function putHostFile(path: string, text: string, mode: number): Promise<void> {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, text, { mode, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function matchesHostProgram({ text, sha256 }: HostProgram): boolean {
  return programHash(text) === sha256;
}
