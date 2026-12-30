import { parseStorageSizes, storageSizeLines } from "../../core/domain/storage-sizes.ts";

export function StorageSizeRows({ sizes }: { readonly sizes: unknown }) {
  const values = parseStorageSizes(sizes);
  if (!values) return null;
  return <>{storageSizeLines(values).map((text) => <p key={text}>{text}</p>)}</>;
}
