// i18n area `ui-owner` (owner: P4-01b, T1558). Keys only; Russian strings live in src/ui/i18n/ru/ui-owner.ts.
export const UI_OWNER_KEYS = [
  "owner.confirm.title", "owner.confirm.yes", "owner.phrase.label", "owner.phrase.wrong",
  "owner.touchid.waiting", "owner.touchid.cancel", "owner.busy", "owner.presence.not_mac", "owner.presence.no_device",
  "owner.presence.no_program", "owner.presence.failed", "owner.error.check_failed", "owner.error.no_reply",
  "owner.refused.kdf_params_weak", "owner.refused.context_incomplete", "owner.refused.unreachable", "owner.stale.unasked",
] as const;

export type UiOwnerKey = (typeof UI_OWNER_KEYS)[number];
