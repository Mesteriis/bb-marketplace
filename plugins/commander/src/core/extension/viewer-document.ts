import { z } from "zod";

export const MAX_WINDOW_BLOCKS = 500;
export const MAX_BLOCK_BYTES = 256 * 1024;

const Index = z.int().nonnegative();
const Range = z.strictObject({ offset: Index, length: Index });
const range = Range.optional();
const Text = z.string().max(MAX_BLOCK_BYTES, { abort: true });

/** A half-open span in UTF-16 code units on a zero-based line within this block. */
const Token = z.strictObject({
  line: Index,
  from: Index,
  to: Index,
  class: z.enum(["keyword", "string", "number", "comment", "type", "function", "operator", "punctuation"]),
});

const TextBlock = z.strictObject({
  kind: z.literal("text"),
  lang: Text.optional(),
  lines: z.array(Text).max(MAX_BLOCK_BYTES, { abort: true }),
  tokens: z.array(Token).max(MAX_BLOCK_BYTES, { abort: true }).optional(),
  firstLine: z.int().positive(),
  range,
}).refine(({ lines, tokens }) => tokens?.every(({ line, from, to }) =>
  from < to && line < lines.length && to <= lines[line].length) ?? true,
"Token span is outside its line or empty");

const HexBlock = z.strictObject({
  kind: z.literal("hex"),
  offset: Index,
  bytes: z.array(z.int().min(0).max(255)).max(MAX_BLOCK_BYTES, { abort: true }),
  labels: z.array(z.strictObject({ offset: Index, length: Index, text: Text })).max(MAX_BLOCK_BYTES, { abort: true }),
  range,
});

const TableBlock = z.strictObject({
  kind: z.literal("table"),
  columns: z.array(Text).max(MAX_BLOCK_BYTES, { abort: true }),
  rows: z.array(z.array(Text).max(MAX_BLOCK_BYTES, { abort: true })).max(MAX_BLOCK_BYTES, { abort: true }),
  range,
}).refine(({ columns, rows }) => rows.every((row) => row.length === columns.length), "Table row width differs from columns");

const TreeBlock = z.strictObject({
  kind: z.literal("tree"),
  // Flat preorder avoids recursion when decoding an untrusted block.
  nodes: z.array(z.strictObject({ depth: Index, label: Text })).max(MAX_BLOCK_BYTES, { abort: true }),
  range,
}).refine(({ nodes }) => nodes.every(({ depth }, index) => depth <= (index === 0 ? 0 : nodes[index - 1].depth + 1)),
"Tree depth skips a parent");

const FieldsBlock = z.strictObject({
  kind: z.literal("fields"),
  pairs: z.array(z.strictObject({ name: Text, value: Text })).max(MAX_BLOCK_BYTES, { abort: true }),
  range,
});

const MessageBlock = z.strictObject({
  kind: z.literal("message"),
  tone: z.enum(["info", "warning", "error"]),
  text: Text,
  range,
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
  blocks: z.array(ViewerBlock).max(MAX_WINDOW_BLOCKS, { abort: true }),
}).refine(({ total, blocks }) => total === undefined || blocks.length <= total, "Window exceeds total block count");
export type ViewerDocument = z.infer<typeof ViewerDocument>;
