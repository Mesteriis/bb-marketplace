import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { LogLink } from "../../core/logs";
import { workspacePath } from "../../core/test-results";
import { useUiRuntime } from "../runtime";
import { FOCUS_RING } from "./inputs";

export function LinkText({ link, text, root }: { link: LogLink; text: string; root: string | null }) {
  const { openFile } = useUiRuntime();
  const target = workspacePath(link.path, root);
  if (openFile === null || target === null) return <>{text}</>;
  return (
    <button
      type="button"
      title={`Open ${target}:${link.line}`}
      onClick={async () => {
        let opened = false;
        try {
          opened = await openFile(target, link.line);
        } catch {
          opened = false;
        }
        if (!opened) toast.error(`Couldn't open ${target}`);
      }}
      className={cn("inline cursor-pointer rounded-sm text-left underline decoration-current/40 underline-offset-2 hover:decoration-current", FOCUS_RING)}
    >
      {text}
    </button>
  );
}
