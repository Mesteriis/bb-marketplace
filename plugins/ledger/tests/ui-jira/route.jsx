import { createRoot } from "react-dom/client";
import { LedgerWorkScreen } from "../../src/adapters/bb/work-screen/index.tsx";
import "../../src/ui/theme/theme.css";

const rights = { registry: true, registryEdit: true, signedFiles: false, time: true, timeEdit: true };
createRoot(document.getElementById("root")).render(<div className="ledger-theme">
  <LedgerWorkScreen screen="clients" sessionId="synthetic" rights={rights}
    rpc={(method, input) => window.ledgerRpc(method, input)} />
</div>);
