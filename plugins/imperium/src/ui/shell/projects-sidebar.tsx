// T1555 (D1202): «Проекты» in the place of BB's thread list. The same list as the panel's own column; BB mounts it as a
// tree of its own, so the choice goes through the one ui-store and the reads through the same ports.
import { useSyncExternalStore } from "react";
import type { ProjectsPort, ProjectWork, WorkFeed } from "../ports.ts";
import type { CampaignFormPort } from "../campaigns/campaign-form.tsx";
import { ProjectsPane } from "../projects/projects-pane.tsx";
import type { UiStore } from "../state/view-state.ts";
import { shellT } from "./i18n.ts";

const NO_FEED: WorkFeed = { get: () => undefined, subscribe: () => () => undefined };

/** The counters of the board read; absent without the feed. */
export function useWork(feed: WorkFeed = NO_FEED): readonly ProjectWork[] | undefined {
  return useSyncExternalStore(feed.subscribe, feed.get, feed.get);
}

const STYLE = `
[data-part="projects-sidebar"] { height: 100%; min-height: 0; overflow: auto; }
[data-part="projects-sidebar"] h2 { margin: 0; padding: 6px 12px; font-size: 16px; font-weight: 600; }
[data-part="projects-sidebar"] [data-testid="projects-list"] { font-size: 14px; }
[data-part="projects-sidebar"] [role="row"] { border-radius: .65em; padding: .7em; margin-bottom: .35em; }
[data-part="projects-sidebar"] [role="row"]:hover { background: var(--accent, var(--muted)); }
[data-part="projects-sidebar"] [data-part="blocked"] { color: var(--warning-text, var(--foreground)); }
`;

export function ProjectsSidebar({ store, port, feed, campaign, detailsBinding }: { readonly detailsBinding?: string; readonly campaign?: CampaignFormPort; readonly store: UiStore; readonly port: ProjectsPort; readonly feed?: WorkFeed | undefined }) {
  const work = useWork(feed);
  const title = shellT("shell.strip.projects");
  return (
    <nav data-part="projects-sidebar" aria-label={title}>
      <style>{STYLE}</style>
      <h2>{title}</h2>
      <ProjectsPane sidebar detailsBinding={detailsBinding} campaign={campaign} store={store} port={port} work={work} />
    </nav>
  );
}
