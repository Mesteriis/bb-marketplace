// Stand entry: the real popover and footer pill with the real `useLimit()`.
// Only the SDK under them is replaced (stand/runtime-shim.mjs).
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { HotspotPopover } from "@/components/footer-indicator";
import { FooterPill } from "@/components/footer-pill";
import { useLimit } from "@/hooks/use-limit";
import { footerView } from "@/lib/footer";

function Harness({ status, closed }: { status: any; closed: () => void }) {
  const limit = useLimit();
  const view = footerView({ latest: status.latest, hot: false, cpuThreshold: status.cpuThreshold });
  return (
    <>
      <div id="pill" className="text-xs">
        <FooterPill
          running={limit.status?.running?.length ?? null}
          limit={limit.status?.available === true ? limit.status.limit : null}
          cpu={view.cpu}
          cpuPercent={status.latest?.cpu ?? null}
          mem={view.mem}
          memPercent={status.latest?.memory?.percent ?? null}
        />
      </div>
      <div id="pop">
        <HotspotPopover state={{ status, error: null, retry() {} }} limit={limit} close={closed} />
      </div>
    </>
  );
}

(globalThis as any).__standApp = { Harness };
export default definePluginApp(() => {});
