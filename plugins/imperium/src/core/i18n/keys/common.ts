// i18n area `common` (owner: P3A). Keys only; Russian strings live in src/ui/i18n/ru/common.ts.
export const COMMON_KEYS = [
  "common.yes",
  "common.no",
  "common.cancel",
  "common.save",
  "common.close",
  "common.copy",
  "common.retry",
  "common.loading",
  "common.empty",
  "common.unknown",
  "common.error",
  "task.moved",
] as const;

export type CommonKey = (typeof COMMON_KEYS)[number];
