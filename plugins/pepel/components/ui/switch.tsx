import * as React from "react";

import { cn } from "../../lib/utils";

/** An on/off control: a real button with the switch role, so Space and Enter toggle it. */
const Switch = React.forwardRef<
  HTMLButtonElement,
  Omit<React.ComponentPropsWithoutRef<"button">, "onChange"> & { checked: boolean; onCheckedChange: (checked: boolean) => void }
>(({ checked, onCheckedChange, className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onCheckedChange(!checked)}
    className={cn(
      "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
      checked ? "bg-primary" : "bg-input",
      className,
    )}
    {...props}
  >
    <span
      aria-hidden="true"
      className={cn(
        "block size-3 rounded-full bg-background shadow-xs transition-transform motion-reduce:transition-none",
        checked ? "translate-x-3.5" : "translate-x-0.5",
      )}
    />
  </button>
));
Switch.displayName = "Switch";

export { Switch };
