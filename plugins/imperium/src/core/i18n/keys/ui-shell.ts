// i18n area `ui-shell` (owner: P4-01). Keys only; Russian strings live in src/ui/i18n/ru/ui-shell.ts.
// The aggregators (keys.ts, ru.ts) do not list this area yet: the integrator adds one line to each.
export const UI_SHELL_KEYS = [
  "shell.title",
  "shell.region.projects",
  "shell.region.board",
  "shell.region.right",
  "shell.collapse.projects",
  "shell.expand.projects",
  "shell.collapse.right",
  "shell.expand.right",
  "shell.regions.hint",
  "shell.section.board",
  "shell.strip.projects",
  "shell.strip.right",
  "shell.unconnected",
  "shell.empty.projects",
  "shell.empty.board",
  "shell.empty.right",
  "shell.empty.unconfirmed",
  "shell.error.load",
  "shell.error.details",
  "shell.right.limited",
  "shell.conn.label",
  "shell.conn.live",
  "shell.conn.stale",
  "shell.conn.lost",
  "shell.conn.lost.banner",
  "shell.conn.lost.banner.unconfirmed",
] as const;

export type UiShellKey = (typeof UI_SHELL_KEYS)[number];
