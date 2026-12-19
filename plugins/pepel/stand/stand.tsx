// Stand entry: the real popover and footer pill with the real `useLimit()`.
// Only the SDK under them is replaced (stand/runtime-shim.mjs).
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { CleanupSection } from "@/components/cleanup-section";
import { HotspotPopover } from "@/components/footer-indicator";
import { FooterPill } from "@/components/footer-pill";
import { useLimit } from "@/hooks/use-limit";
import { footerView } from "@/lib/footer";
import { placesUsed } from "./src/core/slots";

function Harness({ status, closed }: { status: any; closed: () => void }) {
  const limit = useLimit();
  const view = footerView({ latest: status.latest, hot: false, cpuThreshold: status.cpuThreshold });
  return (
    <>
      <div id="pill" className="text-xs">
        <FooterPill
          running={placesUsed(limit.status?.running ?? null)}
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

// The page's Cleanup section as the plugin page shows it, over the stubbed RPC.
function CleanupPage() {
  return (
    <div id="page">
      <CleanupSection />
    </div>
  );
}

(globalThis as any).__standApp = { Harness, CleanupPage };
export default definePluginApp(() => {});
