// WordprocessingML read as a tree (review 2 of L1): a small XML reader without dependencies — elements with attributes,
// text, comments, processing instructions and CDATA; anything else, an unclosed or mismatched element, a stray «<» is
// an error, never a silent loss. On the tree a paragraph mark's properties (`w:pPr`, where Word puts self-closing
// `<w:del/>`, `<w:moveFrom/>`, `<w:vanish/>` of the mark) are never confused with a range of deleted or moved text.

export class DocxReadError extends Error {}

type XmlNode = { name: string; attrs: Record<string, string>; children: (XmlNode | string)[] };

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const codePoint = (value: number) => Number.isInteger(value) && value >= 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff)
  ? String.fromCodePoint(value) : "�";
function decode(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/giu, (whole, name: string) => {
    if (/^#x/iu.test(name)) return codePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return codePoint(Number(name.slice(1)));
    if (Object.hasOwn(entities, name.toLowerCase()) && whole.endsWith(";")) return entities[name.toLowerCase()];
    throw new DocxReadError("unknown entity");
  });
}

const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/gyu;

/** Deeper than this no real document goes (tables in tables, content controls take a few dozen levels); a deeper file is
 * refused as unreliable instead of exhausting the reader (review 3). */
const maxDepth = 1000;

/** The XML as a tree; an error for anything that is not well-formed or nested deeper than `maxDepth`. */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  token.lastIndex = 0;
  let at = 0;
  while (at < xml.length) {
    token.lastIndex = at;
    const found = token.exec(xml);
    if (!found || found.index !== at) throw new DocxReadError(`malformed at ${at}`);
    at = token.lastIndex;
    const [whole, cdata, closing, name, attrText, self, text] = found;
    const top = stack[stack.length - 1];
    if (text !== undefined) top.children.push(decode(text));
    else if (cdata !== undefined) top.children.push(cdata);
    else if (name === undefined) continue;
    else if (closing) {
      if (top.name !== name || stack.length === 1) throw new DocxReadError(`mismatched </${name}>`);
      stack.pop();
    } else {
      const attrs: Record<string, string> = {};
      for (const attr of (attrText ?? "").matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) attrs[attr[1]] = decode(attr[2] ?? attr[3] ?? "");
      const node: XmlNode = { name, attrs, children: [] };
      top.children.push(node);
      if (!self) stack.push(node);
      if (stack.length > maxDepth) throw new DocxReadError("nested too deep");
    }
    void whole;
  }
  if (stack.length !== 1) throw new DocxReadError("unclosed element");
  return root;
}

const elements = (node: XmlNode) => node.children.filter((child): child is XmlNode => typeof child !== "string");
const off = (node: XmlNode) => ["false", "0", "off"].includes(node.attrs["w:val"] ?? "");
/** A run hidden by its own properties: `w:vanish` (unless switched off) or `w:specVanish`. */
function hiddenRun(run: XmlNode) {
  const properties = elements(run).find(child => child.name === "w:rPr");
  return !!properties && elements(properties).some(child => (child.name === "w:vanish" && !off(child)) || child.name === "w:specVanish");
}

/** What is not the document's text: properties (of a paragraph mark, a section, a run), the deleted and the moved-away
 * text (tracked changes read as accepted), the fallback copy of a drawing, field codes. */
const skipped = new Set(["w:pPr", "w:sectPr", "w:rPr", "w:tblPr", "w:trPr", "w:tcPr", "w:del", "w:moveFrom", "w:delText", "w:delInstrText",
  "w:instrText", "mc:Fallback"]);

type Collected = { line: string; boxes: string[] };

/** Parts of an Office Math structure (a numerator, a denominator, an exponent, a radicand…): one space between them. */
const mathParts = new Set(["m:num", "m:den", "m:sup", "m:sub", "m:deg", "m:e", "m:lim", "m:fName"]);
/** Office Math structures whose meaning the plain text loses (fractions, powers, roots, sums, matrices). */
const mathStructures = new Set(["m:f", "m:rad", "m:sSup", "m:sSub", "m:sSubSup", "m:sPre", "m:nary", "m:d", "m:func", "m:limLow", "m:limUpp",
  "m:acc", "m:bar", "m:groupChr", "m:m", "m:eqArr", "m:borderBox", "m:box", "m:phant"]);

function collect(node: XmlNode, into: Collected) {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (skipped.has(child.name)) continue;
    if (child.name === "w:r" && hiddenRun(child)) continue;
    if (child.name === "w:t" || child.name === "m:t") into.line += child.children.filter((part): part is string => typeof part === "string").join("");
    else if (child.name === "w:noBreakHyphen") into.line += "‑";
    else if (child.name === "w:tab" || child.name === "w:ptab") into.line += "\t";
    else if (child.name === "w:br" || child.name === "w:cr") into.line += "\n";
    else if (child.name === "w:txbxContent") into.boxes.push(...blockLines(child));
    else if (child.name === "w:p") into.boxes.push(...paragraphLines(child));
    else {
      if (mathParts.has(child.name) && into.line && !/\s$/u.test(into.line)) into.line += " ";
      collect(child, into);
    }
  }
}

/** One paragraph's lines, then the lines of the text boxes it holds. */
function paragraphLines(paragraph: XmlNode): string[] {
  const into: Collected = { line: "", boxes: [] };
  collect(paragraph, into);
  return [...into.line.split("\n"), ...into.boxes];
}

/** The paragraphs of a block (the body, a table cell, a text box, a note) in order. */
export function blockLines(node: XmlNode): string[] {
  const lines: string[] = [];
  for (const child of elements(node)) {
    if (skipped.has(child.name)) continue;
    if (child.name === "w:p") lines.push(...paragraphLines(child));
    else lines.push(...blockLines(child));
  }
  return lines;
}

/** Footnotes or endnotes of a part, without the separators. */
export function noteLines(root: XmlNode): string[] {
  const notes: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    for (const child of elements(node)) {
      if (child.name === "w:footnote" || child.name === "w:endnote") {
        if (!/separator|continuationNotice/u.test(child.attrs["w:type"] ?? "")) notes.push(child);
      } else walk(child);
    }
  };
  walk(root);
  return notes.flatMap(note => blockLines(note));
}

/** Office Math with a structure (a fraction, a power, a root…) anywhere in the part: its text is read flat. */
export function hasStructuredMath(root: XmlNode): boolean {
  const walk = (node: XmlNode): boolean => elements(node).some(child => mathStructures.has(child.name) || walk(child));
  return walk(root);
}

/** Tracked changes anywhere in the part (insertions, deletions, moves — ranges or marks). */
export function hasTrackedChanges(root: XmlNode): boolean {
  const walk = (node: XmlNode): boolean => elements(node).some(child => ["w:ins", "w:del", "w:moveFrom", "w:moveTo"].includes(child.name) || walk(child));
  return walk(root);
}
