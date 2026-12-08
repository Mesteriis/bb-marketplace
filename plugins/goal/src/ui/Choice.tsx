import React, { useId } from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectItem,
  SelectContent,
} from "@/components/ui/select";
export type Option = { id: string; label: string };
export function Choice({
  label,
  value,
  options,
  change,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Option[];
  change: (s: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Select value={value} onValueChange={change} disabled={disabled}>
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue placeholder="Выберите…" />
        </SelectTrigger>
        <SelectContent align="start" collisionPadding={6}>
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
