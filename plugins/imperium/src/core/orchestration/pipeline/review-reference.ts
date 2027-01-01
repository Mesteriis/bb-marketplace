import { inRun } from "../../ports/stage-brief.ts";

export const REVIEW_REFERENCE_INLINE = 1_500;
const FILE_CHARS = 250_000;

export function reviewReferenceFiles(runId: string, text: string, stem = "review-reference", inline = REVIEW_REFERENCE_INLINE): readonly { path: string; text: string }[] {
  if (text.length <= inline) return [];
  const files: { path: string; text: string }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + FILE_CHARS, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end - 1);
      if (newline >= start) end = newline + 1;
      else if (/^[\uDC00-\uDFFF]$/u.test(text[end]!)) end--;
    }
    const path = inRun(`docs/imperium/{run}/${stem}-${files.length + 1}.txt`, runId);
    files.push({ path, text: text.slice(start, end) });
    start = end;
  }
  return files;
}
