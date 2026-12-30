import { HeaderOutlet, type createHeaderSlot } from "./pipeline/header-slot.tsx";
import { words } from "./i18n/ru/pipeline.ts";
import type { PipelinePort } from "./pipeline/port.ts";
// Корневые компоненты Империума. Код хоста здесь не используется.
import { createButtonStyle } from "./board/create-button.tsx";
import { boardT } from "./board/card.tsx";
import type { OwnerPorts, RightPaneMode, StepPort } from "./ports.ts";
import type { RightPanePort, UseExecutorThread } from "./right-pane/ports.ts";
import { AttentionTab } from "./right-pane/attention-tab.tsx";
import { EventsTab } from "./right-pane/events-tab.tsx";
import { TaskTab } from "./right-pane/task-tab.tsx";
import { appStore } from "./shell/app-store.ts";
import { EscapeScope } from "./shell/escape.tsx";
import type { DataPorts } from "./shell/data-ports.ts";
import type { SlicePorts } from "./shell/slice-slots.tsx";
import { ImperiumHeader } from "./shell/header.tsx";
import { ImperiumApp } from "./shell/imperium-app.tsx";

export function ImperiumRoot({ pipeline, rightMode, projectsInHost, owner, data, slice, rightPort, useThread }: {
  readonly pipeline?: PipelinePort; readonly rightMode?: RightPaneMode; readonly projectsInHost?: boolean; readonly owner?: OwnerPorts; readonly data?: DataPorts; readonly slice?: SlicePorts; readonly rightPort?: RightPanePort;
  readonly useThread?: UseExecutorThread;
}) {
  return <EscapeScope><ImperiumApp pipeline={pipeline} rightMode={rightMode} projectsInHost={projectsInHost} owner={owner} data={data} slice={slice} rightPort={rightPort} useThread={useThread} /></EscapeScope>;
}

export function ImperiumHeaderRoot({header}: {header?: ReturnType<typeof createHeaderSlot>}) {
  if (header) return <EscapeScope><ImperiumHeader actions={<>
    <HeaderOutlet slot={header}>
      <button className="ip-primary" onClick={appStore.askRunCreation}>＋ {words.create}</button>
    </HeaderOutlet>
  </>} /></EscapeScope>;
  return <EscapeScope><ImperiumHeader actions={
    <span data-part="create"><style href="imperium-create" precedence="medium">{createButtonStyle}</style><button type="button" onClick={appStore.askRunCreation}>{boardT("board.create")}</button></span>
  } /></EscapeScope>;
}

// Right tabs BB mounts on its own; they read the same store, and app.tsx gives them the port (P4-06b).
export function TaskTabRoot({ port, steps, useThread }: { readonly port?: RightPanePort; readonly steps?: StepPort; readonly useThread?: UseExecutorThread }) {
  return <EscapeScope><TaskTab store={appStore} port={port} steps={steps} useThread={useThread} /></EscapeScope>;
}

export function AttentionTabRoot({ port }: { readonly port?: RightPanePort }) {
  return <EscapeScope><AttentionTab store={appStore} port={port} /></EscapeScope>;
}

export function EventsTabRoot({ port }: { readonly port?: RightPanePort }) {
  return <EscapeScope><EventsTab store={appStore} port={port} /></EscapeScope>;
}
