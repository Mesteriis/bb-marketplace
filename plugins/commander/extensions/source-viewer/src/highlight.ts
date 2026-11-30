import type { ViewerBlock } from "../../sdk/src/index.ts";
import prism, { type Token } from "../vendor/prismjs/prism.cjs";

type TextBlock = Extract<ViewerBlock, { kind: "text" }>;
type Span = NonNullable<TextBlock["tokens"]>[number];
type TokenClass = Span["class"];

const classes = new Map<string, TokenClass>([
  ["keyword", "keyword"], ["boolean", "keyword"], ["builtin", "type"],
  ["string", "string"], ["char", "string"], ["number", "number"],
  ["comment", "comment"], ["class-name", "type"], ["type", "type"],
  ["function", "function"], ["operator", "operator"], ["punctuation", "punctuation"],
]);

export function highlight(text: string, lang: string, firstLine: number): TextBlock {
  const lines = text.split("\n");
  const tokens: Span[] = [];
  let line = 0;
  let column = 0;

  // Leaf spans preserve source offsets and never overlap their parent tokens.
  function visit(value: string | Token | Array<string | Token>, inherited?: TokenClass) {
    if (typeof value === "string") {
      const parts = value.split("\n");
      for (const [index, part] of parts.entries()) {
        if (index > 0) {
          line++;
          column = 0;
        }
        const to = column + part.length;
        if (inherited && to > column) tokens.push({ line, from: column, to, class: inherited });
        column = to;
      }
    } else if (Array.isArray(value)) {
      for (const child of value) visit(child, inherited);
    } else {
      const aliases = typeof value.alias === "string" ? [value.alias] : value.alias ?? [];
      const kind = classes.get(value.type) ?? aliases.map((alias) => classes.get(alias)).find(Boolean);
      visit(value.content, kind ?? inherited);
    }
  }

  visit(prism.tokenize(text, prism.languages[lang]));
  return { kind: "text", lang, firstLine, lines, tokens };
}
