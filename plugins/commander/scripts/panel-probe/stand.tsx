import { createRoot } from "react-dom/client";
import Tab from "@commander/app.tsx";
import "@commander/src/ui/workspace.css";
createRoot(document.getElementById("root")!).render(<Tab threadId="bench" environment={{id:"bench"}} />);
