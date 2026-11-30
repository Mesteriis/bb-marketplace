import { z } from "zod";
import { canonicalBase64 } from "../path.ts";
import { toBig, type Size } from "../size.ts";

export const MAX_WINDOW_BLOCKS = 500;
export const MAX_BLOCK_BYTES = 256 * 1024;
export const MAX_HEX_BYTES = 128 * 1024;

const Index = z.int().nonnegative();
const Range = z.strictObject({ offset: Index, length: z.int().positive() });
const range = Range.optional();
const title = z.string().max(120).optional();
const Text = z.string().max(MAX_BLOCK_BYTES, { abort: true });

/** A half-open span in UTF-16 code units on a zero-based line within this block. */
const Token = z.strictObject({
  line: Index,
  from: Index,
  to: Index,
  class: z.enum(["keyword", "string", "number", "comment", "type", "function", "operator", "punctuation"]),
});

function splitsSurrogatePair(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function validTokens(lines: string[], tokens: z.infer<typeof Token>[]): boolean {
  const sorted = [...tokens].sort((a, b) => a.line - b.line || a.from - b.from);
  return sorted.every(({ line, from, to }, index) => {
    const text = lines[line];
    const previous = sorted[index - 1];
    return text !== undefined && from < to && to <= text.length
      && !splitsSurrogatePair(text, from) && !splitsSurrogatePair(text, to)
      && (previous?.line !== line || previous.to <= from);
  });
}

const TextBlock = z.strictObject({
  kind: z.literal("text"),
  lang: Text.optional(),
  lines: z.array(Text).max(MAX_BLOCK_BYTES, { abort: true }),
  tokens: z.array(Token).max(MAX_BLOCK_BYTES, { abort: true }).optional(),
  firstLine: z.int().positive(),
  range, title,
}).refine(({ lines, tokens }) => tokens === undefined || validTokens(lines, tokens),
"Invalid or overlapping token span");

function decodedLength(bytes: string): number {
  const padding = bytes.endsWith("==") ? 2 : bytes.endsWith("=") ? 1 : 0;
  return bytes.length / 4 * 3 - padding;
}

const HexBytes = z.union([z.literal(""), canonicalBase64(Math.ceil(MAX_HEX_BYTES / 3) * 4)])
  .refine((bytes) => decodedLength(bytes) <= MAX_HEX_BYTES, { message: "Hex block exceeds the byte limit", abort: true });

const HexBlock = z.strictObject({
  kind: z.literal("hex"),
  offset: Index,
  bytes: HexBytes,
  // Label offsets are relative to this block, unlike the block's source range.
  labels: z.array(Range.extend({ text: Text })).max(MAX_BLOCK_BYTES, { abort: true }),
  range, title,
}).refine(({ bytes, labels }) => {
  const length = decodedLength(bytes);
  return labels.every((label) => label.length <= length - label.offset);
}, "Hex label exceeds the block");

const TableBlock = z.strictObject({
  kind: z.literal("table"),
  columns: z.array(Text).max(MAX_BLOCK_BYTES, { abort: true }),
  rows: z.array(z.array(Text).max(MAX_BLOCK_BYTES, { abort: true })).max(MAX_BLOCK_BYTES, { abort: true }),
  range, title,
}).refine(({ columns, rows }) => rows.every((row) => row.length === columns.length), "Table row width differs from columns");

const TreeBlock = z.strictObject({
  kind: z.literal("tree"),
  // Flat preorder avoids recursion when decoding an untrusted block.
  nodes: z.array(z.strictObject({ depth: Index, label: Text, range })).max(MAX_BLOCK_BYTES, { abort: true }),
  range, title,
}).refine(({ nodes }) => nodes.every(({ depth }, index) => depth <= (index === 0 ? 0 : nodes[index - 1].depth + 1)),
"Tree depth skips a parent");

const FieldsBlock = z.strictObject({
  kind: z.literal("fields"),
  pairs: z.array(z.strictObject({ name: Text, value: Text })).max(MAX_BLOCK_BYTES, { abort: true }),
  range, title,
});

const MessageBlock = z.strictObject({
  kind: z.literal("message"),
  tone: z.enum(["info", "warning", "error"]),
  text: Text,
  range, title,
});

const utf8 = new TextEncoder();

/** Block budget counts UTF-8 JSON bytes. Hex counts raw bytes and bounds its metadata separately. */
export const ViewerBlock = z.discriminatedUnion("kind", [
  TextBlock, HexBlock, TableBlock, TreeBlock, FieldsBlock, MessageBlock,
]).refine((block) => {
  if (block.kind !== "hex") return utf8.encode(JSON.stringify(block)).length <= MAX_BLOCK_BYTES;
  const { bytes: _bytes, ...metadata } = block;
  return utf8.encode(JSON.stringify(metadata)).length <= MAX_BLOCK_BYTES;
}, "Viewer block exceeds the byte limit");
export type ViewerBlock = z.infer<typeof ViewerBlock>;

/**
 * A contiguous window of blocks. Open returns the prefix (possibly empty).
 * viewer.window returns blocks starting at the request's zero-based from, with
 * at most count entries. total is the block count when known, and may be absent.
 * A window may be shorter to fit the shared control frame limit. When total is
 * absent, an empty window signals end of document.
 */
export const ViewerDocument = z.strictObject({
  docId: z.string().min(1),
  total: Index.optional(),
  totalLines: Index.optional(),
  blocks: z.array(ViewerBlock).max(MAX_WINDOW_BLOCKS, { abort: true }),
}).refine(({ total, blocks }) => total === undefined || blocks.length <= total, "Window exceeds total block count");
export type ViewerDocument = z.infer<typeof ViewerDocument>;

/** Validate all source ranges before handing the window to the renderer. */
export function checkDocumentAgainstFile(blocks: readonly ViewerBlock[], fileSize: number | Size): void {
  const size = typeof fileSize === "string" ? toBig(fileSize) : BigInt(fileSize);
  for (const block of blocks) {
    check(block.range);
    if (block.kind === "tree") for (const node of block.nodes) check(node.range);
  }
  function check(range: z.infer<typeof Range> | undefined) {
    if (range && BigInt(range.offset) + BigInt(range.length) > size) {
      throw new RangeError("Viewer block range exceeds file size");
    }
  }
}
