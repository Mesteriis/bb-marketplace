import type { BackupKey } from "../../../core/i18n/keys/backup.ts";

// Баннер резервной копии (P8-02). Копия «проверенная» — только после ATTACH и integrity_check; об этом и говорит текст.
export const BACKUP_RU: Record<BackupKey, string> = {
  "backup.banner.never": "Нет проверенной резервной копии базы. Сделайте копию в каталог вне плагина.",
  "backup.banner.stale": "Нет свежей проверенной резервной копии: последняя старше допустимого срока. Сделайте новую копию.",
  "backup.banner.action": "Сделать копию",
};
