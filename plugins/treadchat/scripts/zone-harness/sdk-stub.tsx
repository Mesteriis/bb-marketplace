// Stand-ins for the BB app SDK hooks the zone UI uses. No host, no network:
// one in-memory composer, one in-memory zone server, one fake side panel.
import { type ReactNode } from "react";
import { harness } from "./state";

export const useComposer = () => {
  harness.useVersion();
  return harness.composer;
};
const withComposer = [harness.composer];
const noComposer: never[] = [];
export const useComposers = () => {
  harness.useVersion();
  return harness.hasComposer ? withComposer : noComposer;
};
// One object for good: the real hook is stable too, and effects depend on it.
const rpcClient = { call: (method: string, input: unknown) => harness.rpc(method, input) };
export const useRpc = () => rpcClient;
export const useRealtime = (channel: string, handler: (payload: unknown) => void) => harness.useRealtime(channel, handler);
const appPanel = { openTab: harness.openTab };
export const experimental_useAppPanel = () => appPanel;
const navigate = {
  toThread: (id: string) => harness.log(`toThread ${id}`),
  experimental_openFilePreview: (options: { target: { path: string } }) => (harness.log(`openFilePreview ${options.target.path}`), true),
};
export const useBbNavigate = () => navigate;
const settings = { values: { animations: false }, isLoading: false };
export const useSettings = () => settings;
export const useSdk = () => ({ threads: { send: async () => ({}) } });
export const experimental_usePluginId = () => "makosh-treadchat";
export const experimental_saveFile = async () => ({ saved: false });
export const experimental_Diff = () => null;
export const experimental_ProviderIcon = () => null;

const GLYPHS: Record<string, string> = { ChevronRight: "›", Archive: "▤", ArchiveRestore: "↺", ExternalLink: "↗", SideChat: "◫", CornerDownRight: "↳", MessageSquarePlus: "✎", ListTodo: "☑" };
export function experimental_Icon({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={className} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", lineHeight: 1 }}>
      {GLYPHS[name] ?? "•"}
    </span>
  );
}

/** Plain-text stand-in for BB's markdown renderer: paragraphs only. */
export function Markdown({ content }: { content: string }) {
  return (
    <>
      {content.split(/\n{2,}/).map((paragraph, index) => (
        <p key={index} className="my-1 whitespace-pre-wrap">
          {paragraph.replace(/[*_`]/g, "")}
        </p>
      ))}
    </>
  );
}
export function UrlLink({ href, children, className, title }: { href: string; children: ReactNode; className?: string; title?: string }) {
  return (
    <a href={href} className={className} title={title} onClick={(event) => event.preventDefault()}>
      {children}
    </a>
  );
}
