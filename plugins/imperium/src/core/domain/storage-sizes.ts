import { z } from "zod";

export const GIB = 1024 ** 3;

const bytes = z.number().int().nonnegative();
const backupSizes = z.object({
  totalBytes: bytes,
  oldest: z.object({ at: bytes.max(253402300799999), bytes }).nullable(),
});
const storageSizes = z.object({ databaseBytes: bytes.nullable(), backups: backupSizes.nullable() });

export type BackupSizes = Readonly<z.infer<typeof backupSizes>>;
export type StorageSizes = Readonly<z.infer<typeof storageSizes>>;

export const parseStorageSizes = (raw: unknown): StorageSizes | undefined => storageSizes.safeParse(raw).data;

function bytesText(bytes: number): string {
  const scale = bytes >= GIB ? GIB : bytes >= 1024 ** 2 ? 1024 ** 2 : bytes >= 1024 ? 1024 : 1;
  const unit = scale === GIB ? "ГиБ" : scale === 1024 ** 2 ? "МиБ" : scale === 1024 ? "КиБ" : "Б";
  return `${(bytes / scale).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ${unit}`;
}

export function storageSizeLines({ databaseBytes, backups }: StorageSizes): readonly string[] {
  const database = databaseBytes === null ? "Размер базы неизвестен" : databaseBytes > 2 * GIB
    ? `База выросла до ${bytesText(databaseBytes)}` : `Размер базы: ${bytesText(databaseBytes)}`;
  if (!backups) return [database, "Размер резервных копий неизвестен"];
  const { oldest, totalBytes } = backups;
  return [database, `Все копии: ${bytesText(totalBytes)}`, oldest
    ? `Самая старая копия: ${bytesText(oldest.bytes)} · ${new Date(oldest.at).toLocaleString("ru-RU")}`
    : "Резервных копий нет"];
}
