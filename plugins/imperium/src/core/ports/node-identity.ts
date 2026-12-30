// Состояние идентичности узла текущего старта (P31-05b): только данные. Получает его адаптер старта, читают операция допуска,
// предикат «узел допущен» и диагностика. Ключей, путей и текстов ошибок здесь нет.
export type NodeIdentityState =
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly nodeId: string; readonly instanceUuid: string; readonly fingerprint: string }
  | { readonly status: "key_missing" }
  | { readonly status: "failed"; readonly code: string };
