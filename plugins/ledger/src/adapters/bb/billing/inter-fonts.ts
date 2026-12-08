// Inter 4.1 Regular and SemiBold (SIL OFL 1.1, THIRD_PARTY_NOTICES.md) for form 2 of the printed invoice: parsed once;
// a character either face has not is refused by name before anything is laid out, as with DejaVu Sans.
import { interRegularBase64, interSemiBoldBase64 } from "./inter.ts";
import { UnprintableError } from "./pdf.ts";
import { parseTrueType, type TrueTypeFont } from "./truetype.ts";

let regular: TrueTypeFont | undefined;
let semiBold: TrueTypeFont | undefined;
export const interRegular = () => regular ??= parseTrueType(Buffer.from(interRegularBase64, "base64"));
export const interSemiBold = () => semiBold ??= parseTrueType(Buffer.from(interSemiBoldBase64, "base64"));

/** Every character of the texts in both faces (and no control character but a line break); otherwise a refusal naming them. */
export function requireInter(texts: readonly string[]) {
  const faces = [interRegular(), interSemiBold()];
  const missing = texts.flatMap(text => [...text.replace(/\r\n|\r|\n/gu, "")].filter(char => char.codePointAt(0)! < 0x20 || char.codePointAt(0) === 0x7f
    || faces.some(face => !face.glyphOf(char.codePointAt(0)!))));
  if (!missing.length) return;
  const named = [...new Set(missing)].map(char => `«${char}» (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`);
  throw new UnprintableError(`В документе есть знаки, которые нельзя напечатать: ${named.join(", ")}.`);
}
