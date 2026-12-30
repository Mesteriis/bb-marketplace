import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Правила git check-ref-format для веток, включая имена с путём и Unicode. */
export const BRANCH_NAME = /^(?!-|HEAD$|[./])(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)))(?!.*[./]$)[^\x00-\x20\x7f~^:?*\[\\]+$/su;

/** Если BB не называет основную ветку, читаем HEAD по прежнему правилу. */
export async function projectCodeBranch(sdk: { readonly projects: Partial<Pick<BbPluginApi["sdk"]["projects"], "branches">> }, projectId: string, hostId: string,
  signal?: AbortSignal): Promise<string | undefined> {
  const result = await sdk.projects.branches?.({ projectId, hostId, limit: 1, ...(signal === undefined ? {} : { signal }) });
  return result?.defaultBranch || undefined;
}

export function projectCodeRef(branch?: string): string {
  return branch === undefined ? "HEAD" : `refs/heads/${branch}`;
}
