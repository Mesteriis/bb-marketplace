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

// The stand draws the lucide glyphs BB's icon set is made of (lucide-static, ISC: icons/LICENSE-lucide); BB's own Icon draws them in the real app.
import messageSquare from "./icons/message-square.svg?raw";
import circleHelp from "./icons/circle-help.svg?raw";
import panelRight from "./icons/panel-right.svg?raw";
import trash2 from "./icons/trash-2.svg?raw";
import xIcon from "./icons/x.svg?raw";
import check from "./icons/check.svg?raw";
import circleCheck from "./icons/circle-check.svg?raw";
import listTodo from "./icons/list-todo.svg?raw";
import palette from "./icons/palette.svg?raw";
const SVGS: Record<string, string> = { MessageSquare: messageSquare, CircleQuestion: circleHelp, PanelRight: panelRight, Trash2: trash2, X: xIcon, Check: check, CircleCheck: circleCheck, ListTodo: listTodo, Palette: palette };
const fitted = (svg: string) => svg.replace(/width="24"\s+height="24"/, 'width="100%" height="100%"').replace(/<!--.*?-->/s, "");

const GLYPHS: Record<string, string> = { ChevronRight: "›", Archive: "▤", ArchiveRestore: "↺", ExternalLink: "↗", SideChat: "◫", CornerDownRight: "↳", MessageSquarePlus: "✎", ListTodo: "☑" };
export function experimental_Icon({ name, className }: { name: string; className?: string }) {
  const svg = SVGS[name];
  if (svg !== undefined) return <span aria-hidden className={className} style={{ display: "inline-flex", ...(className?.includes("size-") ? {} : { width: "1em", height: "1em" }) }} dangerouslySetInnerHTML={{ __html: fitted(svg) }} />;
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
