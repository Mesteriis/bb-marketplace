const icons: Record<string, string> = { Search: "search", Folder: "folder", File: "file", Eye: "eye", X: "x",
  ArrowUp: "arrow-up", ArrowUpDown: "arrow-right-left", FileDiff: "git-compare", Plus: "folder-plus", Lock: "lock",
  ListTodo: "list-checks", Hash: "hash", Keyboard: "keyboard", ComputerCloud: "server", ArrowReloadHorizontal: "refresh-cw",
  Copy: "copy", Trash2: "trash-2", Edit: "pencil", MoveTo: "move", Terminal: "terminal", Laptop: "laptop", FolderPlus: "folder-plus",
  ArrowTurnBackward: "folder-up" };
export function experimental_Icon({ name }: { name: string }) {
  const icon = icons[name];
  return icon ? <span aria-hidden="true" data-icon-root style={{ backgroundColor: "currentColor",
    mask: "url(/icons/" + icon + ".svg) center / contain no-repeat" }} /> : null;
}
const rpc = { async call(method: string, input: unknown, options?: { signal?: AbortSignal }) {
  const res = await fetch("/rpc", {method:"POST", body:JSON.stringify({method,input}), signal:options?.signal});
  const data = await res.json();
  if(!res.ok) throw new Error(data.message);
  return data;
}};
const sdk = { environments: { async get() { return { hostId:"fixture", path: (window as any).__fixturePath }; } } };
export const useRpc = () => rpc;
export const useSdk = () => sdk;
export const useBbNavigate = () => () => {};
export const useRealtime = () => {};
export const experimental_usePluginId = () => "makosh-commander";
export class experimental_PluginRpcCallError extends Error {}
export function definePluginApp(register: any) {
  let component: any;
  register({slots:{fileOpener: () => {},navPanel: () => {},experimental_tab: (tab: any)=>{component=tab.component;}}});
  return component;
}
