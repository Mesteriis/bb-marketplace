// Роли и агенты (P6A-10b): только данные. Функции, которыми операции пользуются, объявляет `application/ops/roster.ts`,
// реализацию подаёт композиция.

export interface ModelChoice {
  readonly providerId: string;
  readonly modelId: string;
}

/** Каталог моделей узла, прочитанный до команды. */
export interface ModelCatalog {
  readonly models: readonly ModelChoice[];
  /** Провайдеры, чей перечень прочитать не удалось: про их модели «нет» сказать нельзя. */
  readonly unreadable: readonly string[];
}

export interface RoleView {
  readonly roleId: string;
  readonly name: string;
  readonly department: string;
  readonly permissions: readonly string[];
  readonly rev: number;
}
