// The High / Normal / Background switch of a main thread: three segments in one group, the
// current one pressed. It only asks; the shown value changes when the answer arrives.
import { cn } from "@/lib/utils";
import type { Priority } from "../src/core/family-shares";

const SEGMENTS: readonly { priority: Priority; label: string }[] = [
  { priority: "high", label: "High" },
  { priority: "normal", label: "Normal" },
  { priority: "background", label: "Background" },
];

export function PrioritySwitch({
  title,
  value,
  disabled,
  onChange,
}: {
  title: string;
  value: Priority;
  /** A change is in flight. */
  disabled: boolean;
  onChange: (priority: Priority) => void;
}) {
  return (
    <div role="group" aria-label={`Priority of ${title}`} className="flex shrink-0 items-center rounded-md border border-border">
      {SEGMENTS.map(({ priority, label }) => {
        const pressed = priority === value;
        return (
          <button
            key={priority}
            type="button"
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() => {
              if (!pressed) onChange(priority);
            }}
            className={cn(
              "h-6 whitespace-nowrap rounded-sm px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 max-md:pointer-coarse:h-11",
              pressed ? "bg-state-hover font-medium text-foreground" : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
