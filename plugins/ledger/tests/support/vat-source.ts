// K2b, stage 2: 303 names where its amounts come from (`source`, `sourceReason`, `calculationRows`, `calculationParts`). A comparison with an
// answer of a version before it leaves out exactly these four fields; every figure is compared as before.
export function withoutVatSource<T>(view: T): Omit<T, "source" | "sourceReason" | "calculationRows" | "calculationParts"> {
  const { source: _source, sourceReason: _reason, calculationRows: _rows, calculationParts: _parts, ...rest } = view as T & { source?: unknown; sourceReason?: unknown;
    calculationRows?: unknown; calculationParts?: unknown };
  return rest;
}
