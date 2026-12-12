// «Обновляется…»: a request that lasts longer than a glance. Quick requests show nothing, so the line never blinks
// (docs/specs/2026-12-12-ui-motion-design.md).
import { createElement as h, useEffect, useState, useSyncExternalStore } from "react";
import { TopBarBusy } from "../../../ui/shell/top-bar.ts";
import type { InFlight } from "../client/in-flight.ts";

/** How long a request runs before the shell says so. */
export const busyDelayMs = 300;

function useBusy(inFlight: Pick<InFlight, "count" | "subscribe">): boolean {
  const flying = useSyncExternalStore(inFlight.subscribe, () => inFlight.count() > 0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!flying) {
      setBusy(false);
      return;
    }
    const timer = setTimeout(() => setBusy(true), busyDelayMs);
    return () => clearTimeout(timer);
  }, [flying]);
  return busy;
}

/**
 * The top bar's line. A part of its own: it alone is drawn again when a request starts or ends — the workspace and
 * its screens are not (a screen drawn again for every request would start its reads again).
 */
export function BusyLine({ inFlight }: { inFlight: Pick<InFlight, "count" | "subscribe"> }) {
  return h(TopBarBusy, { busy: useBusy(inFlight) });
}
