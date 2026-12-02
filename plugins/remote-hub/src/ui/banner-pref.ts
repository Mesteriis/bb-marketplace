// The owner's choice to hide the corner notice about active agents (the AgentBanner). A display preference of this
// browser, not an access rule: the Agent activity screen still lists every session an agent opened or drives, and the
// watching rule is unaffected. A missing or broken storage means "shown": the visible reading is the default.
const KEY = "remote-hub.agent-banner.hidden";
/** Fired on the window when the choice changes, so the open banner follows it at once. */
export const BANNER_PREF_EVENT = "remote-hub:agent-banner-pref";

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

function local(): (Reader & Writer) | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function bannerHidden(storage: Reader | undefined = local()): boolean {
  try {
    return storage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setBannerHidden(value: boolean, storage: Writer | undefined = local(), target: EventTarget | undefined = globalThis.window): void {
  if (value) storage?.setItem(KEY, "1");
  else storage?.removeItem(KEY);
  target?.dispatchEvent(new Event(BANNER_PREF_EVENT));
}
