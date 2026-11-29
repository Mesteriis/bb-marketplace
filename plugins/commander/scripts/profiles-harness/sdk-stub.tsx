// A stand-in for the plugin runtime's icon: Lucide icons (ISC) from the stage-2b design folder drawn inline.
import lock from "../../docs/design/stage-2b/icons/lock.svg?raw";
import hash from "../../docs/design/stage-2b/icons/hash.svg?raw";
import search from "../../docs/design/stage-2b/icons/search.svg?raw";
import x from "../../docs/design/stage-2b/icons/x.svg?raw";
import keyboard from "../../docs/design/stage-2b/icons/keyboard.svg?raw";
import pencil from "../../docs/design/stage-2b/icons/pencil.svg?raw";
import trash from "../../docs/design/stage-2b/icons/trash-2.svg?raw";
import alert from "../../docs/design/stage-2b/icons/triangle-alert.svg?raw";
import refresh from "../../docs/design/stage-2b/icons/refresh-cw.svg?raw";
import server from "../../docs/design/stage-2b/icons/server.svg?raw";
import list from "../../docs/design/stage-2b/icons/list-checks.svg?raw";
import chevronRight from "../../docs/design/stage-2b/icons/chevron-right.svg?raw";
import chevronDown from "../../docs/design/stage-2b/icons/chevron-down.svg?raw";
import key from "../../docs/design/stage-2b/icons/key-round.svg?raw";
import check from "../../docs/design/stage-2b/icons/circle-check.svg?raw";
import laptop from "../../docs/design/stage-2b/icons/laptop.svg?raw";

const icons: Record<string, string> = {
  Lock: lock, Hash: hash, Search: search, X: x, Keyboard: keyboard, Edit: pencil, Trash2: trash, AlertTriangle: alert,
  ArrowReloadHorizontal: refresh, Folder: server, ComputerCloud: server, ListTodo: list, ArrowLeft: chevronRight, Key: key, Check: check,
  ChevronDown: chevronDown, Laptop: laptop,
  Plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>',
};

export function experimental_Icon({ name }: { name: string }) {
  const svg = (icons[name] ?? "").replace(/<!--[\s\S]*?-->/, "").replace(/width="24"/, 'width="16"').replace(/height="24"/, 'height="16"');
  return <span aria-hidden="true" data-icon-root style={{ display: "inline-flex", width: 16, height: 16, flex: "none", transform: name === "ArrowLeft" ? "rotate(180deg)" : undefined }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
