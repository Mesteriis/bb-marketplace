import type { Card } from "./port.ts";

type Icon = Card["state"] | "pause" | "idea" | "chevron" | "backend" | "window" | "search" | "filter" | "list" | "queue";
const paths: Record<Icon, string> = {
  pause: "M8 5v14M16 5v14",
  idea: "M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4",
  queue: "M3 6h2m4 0h12M3 12h2m4 0h12M3 18h2m4 0h12",
  chevron: "M6 9l6 6 6-6",
  backend: "M9 3Q6 3 6 6v3q0 3-3 3 3 0 3 3v3q0 3 3 3M15 3q3 0 3 3v3q0 3 3 3-3 0-3 3v3q0 3-3 3",
  window: "M3 4h18v16H3zM3 9h18M7 6.5h.1",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  filter: "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  list: "M3 4h18v16H3zM7 9h10M7 14h6",
  new: "M6 4h12v16H6z M9 9h6 M9 13h4",
  work: "M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16",
  quality: "M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6",
  commands: "M2 6l2 2 4-5M11 6h10M2 16l2 2 4-5M11 16h10",
  review: "M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  test: "M9 3h6 M10 3v7L4 20h16l-6-10V3 M8 14h8",
  rework: "M4 9l5-5 M4 9l5 5 M4 9h10a6 6 0 0 1 0 12h-2",
  merging: "M6 3v18 M18 3v5q0 7-12 7 M2 7l4-4 4 4",
  accepted: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7",
  waiting_owner: "M3 3h18v14H9l-6 4zM8 8h8M8 12h4",
  cancelled: "M5 5l14 14 M5 19L19 5",
};
export function CardIcon({ state }: { state: Icon }) {
  return (
    <svg
      aria-hidden="true" width="1em" height="1em"
      data-state={state}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[state]} />
    </svg>
  );
}

export function AreaIcon({label}:{label:string|null}) {
  const icon = /бэкенд|бекенд|backend|api|^go$/i.test(label ?? "") ? "backend"
    : /интерфейс|frontend|фронт|react|^ui$/i.test(label ?? "") ? "window" : "new";
  return <CardIcon state={icon}/>;
}
