import type { GraphBuilderStatus } from "../core/application/view/code-graph-map.ts";
export type { CodeGraphViewData, GraphBuilderState, GraphBuilderStatus, GraphPartLink } from "../core/application/view/code-graph-map.ts";

export interface GraphBuilderDetails extends GraphBuilderStatus {
  readonly version: string;
  readonly license: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly installed?: boolean;
  readonly builtAt?: number;
  readonly bytes?: number;
}

export interface CodeGraphSettingsData {
  readonly editable: boolean;
  readonly builders: readonly GraphBuilderDetails[];
}

export type CodeGraphChange = { readonly builderId: string } & (
  | { readonly kind: "install"; readonly approved: true }
  | { readonly kind: "rebuild" }
  | { readonly kind: "enable"; readonly enabled: boolean }
);

export interface CodeGraphSettingsPort {
  read(projectId: string): Promise<CodeGraphSettingsData>;
  change(projectId: string, command: CodeGraphChange): Promise<CodeGraphSettingsData>;
}
