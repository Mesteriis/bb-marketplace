// i18n area `ui-campaigns` (owner: P5-09). Keys only; Russian strings live in src/ui/i18n/ru/ui-campaigns.ts.
export const UI_CAMPAIGNS_KEYS = [
  "campaigns.form.heading", "campaigns.form.title", "campaigns.form.goal", "campaigns.form.purpose", "campaigns.form.scenarios",
  "campaigns.form.configurations", "campaigns.form.delivery", "campaigns.form.authority", "campaigns.form.exclusions",
  "campaigns.form.acceptance", "campaigns.form.code", "campaigns.form.text", "campaigns.form.basis", "campaigns.form.submit",
  "campaigns.form.project", "campaigns.created", "campaigns.refused", "campaigns.failed",
  "campaigns.earlier",
] as const;

export type UiCampaignsKey = (typeof UI_CAMPAIGNS_KEYS)[number];
