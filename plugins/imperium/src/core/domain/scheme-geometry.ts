export const SCHEME_BOX = { width: 208, height: 64 } as const;

export interface SchemePoint { readonly x: number; readonly y: number }
export interface SchemeLink {
  readonly a: string;
  readonly b: string;
  readonly count: number;
  readonly back: number;
}
export interface SchemeLayoutInput {
  readonly nodes: readonly { readonly id: string }[];
  readonly links: readonly SchemeLink[];
}
export interface PlacedScheme {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly ({ readonly id: string } & SchemePoint)[];
  readonly lines: readonly (SchemeLink & { readonly points: readonly SchemePoint[] })[];
}
