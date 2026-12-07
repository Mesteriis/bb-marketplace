// K2b, stage 2: 303 names where its amounts come from (`source`, `sourceReason`, `calculationRows`). A comparison with an
// answer of a version before it leaves out exactly these three fields; every figure is compared as before.
export function withoutVatSource<T>(view: T): Omit<T, "source" | "sourceReason" | "calculationRows"> {
  const { source: _source, sourceReason: _reason, calculationRows: _rows, ...rest } = view as T & { source?: unknown; sourceReason?: unknown; calculationRows?: unknown };
  return rest;
}
