import type { AbortSignalLike } from "./errors.ts";
import type { PlacedScheme, SchemeLayoutInput } from "../domain/scheme-geometry.ts";

export { SCHEME_BOX, type PlacedScheme, type SchemeLayoutInput, type SchemeLink, type SchemePoint } from "../domain/scheme-geometry.ts";

export interface SchemeLayout {
  place(input: SchemeLayoutInput, signal?: AbortSignalLike): Promise<PlacedScheme>;
}
