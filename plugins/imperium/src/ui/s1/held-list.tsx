// What waits under the hold, the same in the block and in the window: the list with its fingerprint, and apart from it
// the corrupt rows and the obligations to stop.
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { HoldState } from "./hold-state.ts";
import type { S1Translator } from "./text.ts";

export function HeldList({ t, hold }: { readonly t: S1Translator; readonly hold: HoldState }) {
  const byMode = hold.heldCount - hold.heldIds.length;
  // The fingerprint of the list is what is signed: without rituals there is nothing to compare it with (D1193).
  const unasked = useConfirmFree();
  return (
    <>
      <p>{t("s1.hold.counts", { pending: hold.pending, unknown: hold.unknown })}</p>
      {hold.heldIds.length === 0
        ? <p>{t("s1.hold.empty")}</p>
        : <ul data-part="held">{hold.heldIds.map((id) => <li key={id}><code>{id}</code></li>)}</ul>}
      {byMode > 0 ? <p>{t("s1.hold.more", { count: byMode })}</p> : null}
      {hold.unreadable === 0 ? null
        : <p>{hold.unreadable === null ? t("s1.hold.corruptUnknown") : t("s1.hold.corrupt", { count: hold.unreadable })}</p>}
      {hold.stopRequests ? <p>{t("s1.hold.stops", { count: hold.stopRequests })}</p> : null}
      {unasked || hold.heldHash === null ? null : <p>{t("s1.hold.hash", { hash: hold.heldHash })}</p>}
    </>
  );
}
